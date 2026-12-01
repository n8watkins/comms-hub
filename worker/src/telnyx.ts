// The only place the Worker talks to the Telnyx API: Call Control commands.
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

export interface TelnyxClient {
  /** POST /calls/{call_control_id}/actions/{action}. Resolves on 2xx, throws TelnyxCommandError. */
  command(callControlId: string, action: string, body: Record<string, unknown>, commandId: string): Promise<void>;
  /**
   * Downloads a recording from a link (https only), either one carried by `call.recording.saved` or a
   * download URL from `GET /recordings/{id}`. Throws on any failure.
   */
  downloadRecording(url: string): Promise<RecordingFile>;
  /** GET /recordings/{recording_id}: its `download_urls.mp3` (or `.wav`), or null when it has none. */
  recordingDownloadUrl(recordingId: string): Promise<string | null>;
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

    async command(callControlId, action, body, commandId) {
      const url = `${base}/calls/${encodeURIComponent(callControlId)}/actions/${action}`;
      let response: Response;
      try {
        response = await doFetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ ...body, command_id: commandId }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.name : "error";
        throw new TelnyxCommandError(`${action} failed: ${reason}`, null, true);
      }
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      let detail = "";
      try {
        const json = await response.json<{ errors?: Array<{ code?: unknown; title?: unknown }> }>();
        const first = json.errors?.[0];
        detail = [first?.code, first?.title].filter((v) => typeof v === "string" || typeof v === "number").join(" ");
      } catch {
        // No readable error body.
      }
      throw new TelnyxCommandError(
        `${action} failed: HTTP ${response.status}${detail ? ` ${detail}` : ""}`,
        response.status,
        response.status === 429 || response.status >= 500,
      );
    },
  };
}
