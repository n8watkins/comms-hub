// The only place the Worker talks to the Telnyx API: Call Control commands, Dial, call status and recordings.
// Every command carries a command_id so a repeated delivery of the same event cannot repeat it
// (Telnyx ignores a command with the same command_id for the same call_control_id).

const DEFAULT_BASE = "https://api.telnyx.com/v2";
const DEFAULT_TIMEOUT_MS = 5000;

export class TelnyxCommandError extends Error {
  constructor(
    message: string,
    /** HTTP status, or null when the request failed before an answer (network, timeout). */
    readonly status: number | null,
    /** Worth retrying: timeouts, network errors, 429 and 5xx. */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "TelnyxCommandError";
  }
}

/** A recording downloaded from Telnyx. */
export interface RecordingFile {
  bytes: ArrayBuffer;
  contentType: string;
}

/** The longest recording the Worker will copy (a dual channel mp3 of a long call is a few MB). */
export const MAX_RECORDING_BYTES = 50 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** The new call leg a Dial command created. */
export interface DialedLeg {
  callControlId: string;
  callLegId: string | null;
  callSessionId: string | null;
}

export interface TelnyxClient {
  /** POST /calls/{call_control_id}/actions/{action}. Resolves on 2xx, throws TelnyxCommandError. */
  command(callControlId: string, action: string, body: Record<string, unknown>, commandId: string): Promise<void>;
  /**
   * POST /calls (Dial): places a new outbound leg and returns its ids. Throws TelnyxCommandError,
   * also when a 2xx answer carries no call control id.
   */
  dial(body: Record<string, unknown>, commandId: string): Promise<DialedLeg>;
  /** PUT /calls/{call_control_id}/actions/client_state_update. Throws TelnyxCommandError. */
  updateClientState(callControlId: string, clientState: string): Promise<void>;
  /** GET /calls/{call_control_id}: whether the leg is still up. A 404 counts as not alive. Throws otherwise. */
  isAlive(callControlId: string): Promise<boolean>;
  /**
   * Downloads a recording from a link (https only), either one carried by `call.recording.saved` or a
   * download URL from `GET /recordings/{id}`. Throws on any failure.
   */
  downloadRecording(url: string): Promise<RecordingFile>;
  /** GET /recordings/{recording_id}: its `download_urls.mp3` (or `.wav`), or null when it has none. */
  recordingDownloadUrl(recordingId: string): Promise<string | null>;
  /**
   * DELETE /recordings/{recording_id}: permanently deletes Telnyx's own copy of a recording. Resolves when it is
   * gone (2xx, or 404 because it already was); throws TelnyxCommandError otherwise. Only the retention cleanup and
   * "delete this person's data" call it (retention.ts). Not tried against the live account yet.
   */
  deleteRecording(recordingId: string): Promise<void>;
}

export interface TelnyxClientOptions {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

export function createTelnyxClient(options: TelnyxClientOptions): TelnyxClient {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const base = options.baseUrl ?? DEFAULT_BASE;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  /** Sends one API request and turns any failure into a TelnyxCommandError. Returns the 2xx response. */
  async function send(label: string, method: string, path: string, body?: Record<string, unknown>): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.name : "error";
      throw new TelnyxCommandError(`${label} failed: ${reason}`, null, true);
    }
    if (response.ok) return response;
    let detail = "";
    try {
      const json = await response.json<{ errors?: Array<{ code?: unknown; title?: unknown }> }>();
      const first = json.errors?.[0];
      detail = [first?.code, first?.title].filter((v) => typeof v === "string" || typeof v === "number").join(" ");
    } catch {
      // No readable error body.
    }
    throw new TelnyxCommandError(
      `${label} failed: HTTP ${response.status}${detail ? ` ${detail}` : ""}`,
      response.status,
      response.status === 429 || response.status >= 500,
    );
  }

  async function download(url: string, withAuth: boolean): Promise<Response> {
    return doFetch(url, {
      headers: withAuth ? { Authorization: `Bearer ${options.apiKey}` } : {},
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  }

  return {
    async downloadRecording(url) {
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        throw new Error("recording url is not a url");
      }
      if (target.protocol !== "https:") throw new Error("recording url is not https");
      // Event links are pre-signed and need no key. Whether the API's download URLs need one is not
      // settled in Telnyx's documentation, so a 401 or 403 from a telnyx.com host is retried once with
      // the key. The key is never sent to any other host.
      let response = await download(url, false);
      if ((response.status === 401 || response.status === 403) && target.hostname.endsWith(".telnyx.com")) {
        await response.body?.cancel();
        response = await download(url, true);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`recording download failed: HTTP ${response.status}`);
      }
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > MAX_RECORDING_BYTES) {
        await response.body?.cancel();
        throw new Error("recording is too large");
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength === 0) throw new Error("recording is empty");
      if (bytes.byteLength > MAX_RECORDING_BYTES) throw new Error("recording is too large");
      const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      const contentType = type.startsWith("audio/") ? type : url.toLowerCase().includes(".wav") ? "audio/wav" : "audio/mpeg";
      return { bytes, contentType };
    },

    async recordingDownloadUrl(recordingId) {
      const response = await doFetch(`${base}/recordings/${encodeURIComponent(recordingId)}`, {
        headers: { Authorization: `Bearer ${options.apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`recording lookup failed: HTTP ${response.status}`);
      }
      const json = await response.json<{ data?: { download_urls?: { mp3?: unknown; wav?: unknown } } }>();
      const urls = json.data?.download_urls;
      const pick = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
      return pick(urls?.mp3) ?? pick(urls?.wav);
    },

    async deleteRecording(recordingId) {
      try {
        const response = await send("recording_delete", "DELETE", `/recordings/${encodeURIComponent(recordingId)}`);
        await response.body?.cancel();
      } catch (error) {
        // Already gone counts as done: a repeated delete must not keep failing.
        if (error instanceof TelnyxCommandError && error.status === 404) return;
        throw error;
      }
    },

    async command(callControlId, action, body, commandId) {
      const response = await send(action, "POST", `/calls/${encodeURIComponent(callControlId)}/actions/${action}`, {
        ...body,
        command_id: commandId,
      });
      await response.body?.cancel();
    },

    async dial(body, commandId) {
      const response = await send("dial", "POST", "/calls", { ...body, command_id: commandId });
      let data: { call_control_id?: unknown; call_leg_id?: unknown; call_session_id?: unknown } | undefined;
      try {
        data = (await response.json<{ data?: typeof data }>()).data;
      } catch {
        data = undefined;
      }
      const pick = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
      const callControlId = pick(data?.call_control_id);
      // Without the new leg's id the Worker could not cancel it, so this counts as a failed dial.
      if (!callControlId) throw new TelnyxCommandError("dial failed: no call_control_id in the answer", response.status, false);
      return { callControlId, callLegId: pick(data?.call_leg_id), callSessionId: pick(data?.call_session_id) };
    },

    async updateClientState(callControlId, clientState) {
      const response = await send(
        "client_state_update",
        "PUT",
        `/calls/${encodeURIComponent(callControlId)}/actions/client_state_update`,
        { client_state: clientState },
      );
      await response.body?.cancel();
    },

    async isAlive(callControlId) {
      try {
        const response = await send("call_status", "GET", `/calls/${encodeURIComponent(callControlId)}`);
        const json = await response.json<{ data?: { is_alive?: unknown } }>();
        return json.data?.is_alive === true;
      } catch (error) {
        // Telnyx keeps a call's status for 10 minutes after it ended; after that the call is unknown.
        if (error instanceof TelnyxCommandError && error.status === 404) return false;
        throw error;
      }
    },
  };
}
