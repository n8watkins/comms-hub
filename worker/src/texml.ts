// TeXML responses. Plain strings: the documents are tiny and fixed.

export const VOICEMAIL_GREETING =
  "You've reached Nathan Watkins. Please leave a message after the tone. This call is recorded.";
export const VOICEMAIL_MAX_SECONDS = 120;

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function voicemailTexml(recordingCallbackUrl: string): string {
  return `${XML_HEADER}
<Response>
  <Say>${escapeText(VOICEMAIL_GREETING)}</Say>
  <Record maxLength="${VOICEMAIL_MAX_SECONDS}" timeout="5" playBeep="true" trim="trim-silence" channels="single" recordingStatusCallback="${escapeXml(recordingCallbackUrl)}" recordingStatusCallbackMethod="POST" recordingStatusCallbackEvent="completed"/>
  <Hangup/>
</Response>`;
}

export function assistantTexml(assistantId: string, afterUrl: string): string {
  return `${XML_HEADER}
<Response>
  <Connect action="${escapeXml(afterUrl)}" method="POST">
    <AIAssistant id="${escapeXml(assistantId)}"/>
  </Connect>
</Response>`;
}

export function hangupTexml(): string {
  return `${XML_HEADER}
<Response>
  <Hangup/>
</Response>`;
}

export function texmlResponse(body: string): Response {
  return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } });
}
