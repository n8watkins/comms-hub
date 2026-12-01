// Copied from worker/src/telnyx.ts on purpose (see src/auth.ts for why).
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

export interface TelnyxClient {
  /** POST /calls/{call_control_id}/actions/{action}. Resolves on 2xx, throws TelnyxCommandError. */
  command(callControlId: string, action: string, body: Record<string, unknown>, commandId: string): Promise<void>;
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

  return {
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
