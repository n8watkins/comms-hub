# Texting API

The contract between the call Worker and the apps (the Android app first) for texting and the person history.
The server side is built and tested, and switched off: see `worker/README.md`, "Texting (built, switched off)".
Every example uses made-up people and 555-01xx numbers.

## The rules every client follows

- Every route needs the owner's session, as the rest of `/api`: a device token (`Authorization: Bearer ...`) or the Hub's Cloudflare Access session.
- Read `GET /api/status` first.
  While `status.texting` is `false`, show no texting screen, tab, button or badge anywhere.
  Every `/api/texts/**` route then answers 404 `texting_off`; treat that the same way (hide texting) if it ever arrives.
- `GET /api/people/<number>/history` works in both states; it holds texts only while texting is on (`texting: true` in its answer).
- Every text is the texter's own words: show it as plain text, never as HTML, and keep its line breaks.
- Numbers are E.164 (`+15555550123`); in a path, URL-encode the `+` as `%2B`.
  A short code (3 to 8 digits) can appear as the other party of an incoming text.
- Times are UTC ISO-8601 strings.
- Paging: `cursor` is opaque; pass `nextCursor` back as it is, and stop when it is `null`.
  `limit` is 1 to 100 (default 30); anything else is 400 `bad_limit`, a broken cursor 400 `bad_cursor`.
- Errors are `{"error": {"code": "...", "message": "..."}}`; `message` is one plain sentence fit to show the owner.

## Objects

### Text

```json
{
  "id": "t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e",
  "direction": "incoming",
  "number": "+15555550123",
  "text": "Hi, is Tuesday still good?",
  "media": null,
  "status": "received",
  "error": null,
  "at": "2026-12-13T18:04:11.000Z",
  "sentAt": null,
  "deliveredAt": null,
  "parts": 1,
  "read": false
}
```

| Field | Meaning |
| --- | --- |
| `id` | The text's id (`t_` and 32 hex characters). |
| `direction` | `incoming` or `outgoing`. |
| `number` | The other party. |
| `text` | The words. For a picture message without words it is `"Picture message"`. |
| `media` | `null`, or `{"count": 2, "types": ["image/jpeg"]}` for a picture message. The pictures themselves are never stored or served. |
| `status` | Incoming: `received`. Outgoing: `sending` (not confirmed by Telnyx yet), `queued`, `sent`, `delivered`, `failed`, `unconfirmed` (the carrier never confirmed delivery). |
| `error` | For a failed or unconfirmed outgoing text, `{"code": "40002", "message": "The carrier blocked the message as spam."}` (Telnyx's code and reason), else `null`. |
| `at` | When it arrived, or when the owner sent it. Conversations are ordered by this. |
| `sentAt` | When Telnyx handed an outgoing text to the carrier, else `null`. |
| `deliveredAt` | When the carrier confirmed delivery (status `delivered`), else `null`. |
| `parts` | SMS parts Telnyx counted, when known. |
| `read` | `false` only for an incoming text the owner has not opened. |

### Conversation

```json
{
  "number": "+15555550123",
  "name": "Alex Example",
  "contact": { "name": "Alex Example", "organization": "Example Plumbing", "personal": false },
  "lastMessage": { "...": "a Text" },
  "unread": 2,
  "optedOut": false,
  "blocked": false
}
```

`name` and `contact` come from the owner's Google contacts (null when the number is not a contact; show the formatted number).
`optedOut` is true after the person texted STOP: show it, and disable the compose box with "This number texted STOP. They can text START to hear from you again."
`blocked` is true when the number is on the block list: sending is refused.

## Routes

### GET /api/texts/conversations?cursor=&limit=

One row per person, the newest conversation first.

```json
{
  "conversations": [
    {
      "number": "+15555550123",
      "name": "Alex Example",
      "contact": { "name": "Alex Example", "organization": "Example Plumbing", "personal": false },
      "lastMessage": {
        "id": "t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e", "direction": "incoming", "number": "+15555550123",
        "text": "Hi, is Tuesday still good?", "media": null, "status": "received", "error": null,
        "at": "2026-12-13T18:04:11.000Z", "sentAt": null, "deliveredAt": null, "parts": 1, "read": false
      },
      "unread": 1,
      "optedOut": false,
      "blocked": false
    }
  ],
  "nextCursor": null
}
```

### GET /api/texts/conversations/:number?cursor=&limit=

One conversation, the newest text first (reverse it for a chat view, and load older pages with `nextCursor` as the owner scrolls up).
A number with no texts answers 200 with an empty `messages` list, so a new conversation can be opened from a contact.

```json
{
  "conversation": {
    "number": "+15555550123",
    "name": "Alex Example",
    "contact": { "name": "Alex Example", "organization": "Example Plumbing", "personal": false },
    "optedOut": false,
    "blocked": false,
    "unread": 1
  },
  "messages": [ { "...": "Text, newest first" } ],
  "nextCursor": "MjAyNi0xMi0xM1QxNzo1OTowMC4wMDBafHRfMDAx"
}
```

Errors: 400 `bad_number`, `bad_cursor`, `bad_limit`.

### POST /api/texts/conversations/:number/read

Marks every incoming text from that number read.
Call it when the conversation is shown.
Answers 204, also when nothing was unread.

### GET /api/texts/:id

One text, `{"text": Text}`, or 404 `not_found`.
A text notification carries only the id (below); fetch the text with this, then open its conversation by `text.number`.

### POST /api/texts

Sends one text from the business number.

Headers: `Content-Type: application/json` and `Idempotency-Key: <8 to 64 letters, digits, - or _>`.
Make a new key (a UUID) when the owner presses Send, keep it with the pending text, and send the same key on every retry of that text.

```json
{ "to": "+15555550123", "text": "Yes, Tuesday at 10 works. See you then." }
```

`to` may be typed as people write it (`(555) 555-0123`); it is sent as E.164.

201, sent to Telnyx:

```json
{
  "text": {
    "id": "t_9a8b7c6d5e4f30211a2b3c4d5e6f7081", "direction": "outgoing", "number": "+15555550123",
    "text": "Yes, Tuesday at 10 works. See you then.", "media": null, "status": "queued", "error": null,
    "at": "2026-12-13T18:06:00.000Z", "sentAt": null, "deliveredAt": null, "parts": 1, "read": true
  },
  "replayed": false
}
```

200 with `"replayed": true`: the same key was sent before; this is that text, as it is now (it was not sent again).

The status then moves on its own (`sent`, `delivered` or `failed`); refresh the conversation to see it.
There is no push for a status change.

Errors, each with nothing sent unless it says otherwise:

| Status | Code | When |
| --- | --- | --- |
| 400 | `bad_body` | The body is not a JSON object. |
| 400 | `bad_idempotency_key` | The header is missing or malformed. |
| 400 | `bad_number` | `to` is not text. |
| 400 | `number_not_allowed` | Not a US or Canadian number: emergency, service code, premium, Caribbean or US territory, international, or not a number. The message says which. |
| 400 | `empty_text` | Nothing to send. |
| 400 | `text_too_long` | More than 4 SMS parts: 612 plain characters, or 268 with an emoji or another special character. Count on the client with the same rule (GSM-7: 160 in one part, 153 per part; otherwise 70 and 67) and stop typing there. |
| 403 | `number_blocked` | The number is on the block list. |
| 403 | `opted_out` | The person texted STOP. Also when Telnyx refused for that reason (then `text` holds the failed text). |
| 404 | `texting_off` | Texting is switched off. |
| 409 | `send_in_progress` | The same key is being sent right now; try again in a few seconds. |
| 422 | `idempotency_key_reused` | The key was used for different words or another number. A client bug: make a new key per text. |
| 429 | `daily_cap_reached` | The daily cap (50 texts in any 24 hours, by default) is reached. |
| 429 | `number_cap_reached` | The cap for one number (10 in any hour, by default) is reached. |
| 502 | `send_unconfirmed` | Telnyx did not answer, so it is not known whether the text went out. `text` holds it with status `sending`. Retry with the same key: it goes out at most once. |
| 502 | `telnyx_refused` | Telnyx refused it; nothing went out. `text` holds it with status `failed` and Telnyx's reason. Show it as failed, with a way to send again (with a new key). |
| 503 | `texting_not_set_up` | The messaging profile or the business number is not configured on the server. |

### GET /api/people/:number/history?cursor=&limit=

Everything with one person, newest first: calls in both directions, and texts while texting is on.
One cursor pages through both.

```json
{
  "person": {
    "number": "+15555550123",
    "name": "Alex Example",
    "contact": { "name": "Alex Example", "organization": "Example Plumbing", "personal": false },
    "blocked": false,
    "optedOut": false
  },
  "texting": true,
  "items": [
    {
      "type": "text",
      "at": "2026-12-13T18:06:00.000Z",
      "text": { "...": "a Text" }
    },
    {
      "type": "call",
      "at": "2026-12-12T16:30:00.000Z",
      "call": {
        "id": "v3:example-call-session-0001",
        "kind": "assistant",
        "direction": "incoming",
        "durationSecs": 95,
        "summary": "Asked for a quote on a bathroom remodel."
      }
    }
  ],
  "nextCursor": null
}
```

| Field | Meaning |
| --- | --- |
| `person.optedOut` | `null` while texting is off. |
| `texting` | Whether texts are part of this feed. |
| `items[].type` | `call` or `text`. Ignore any other type a later server may add. |
| `call.id` | Opens the call (`GET /api/calls/<id>`). |
| `call.kind` | `assistant`, `human`, `voicemail`, `missed`, `blocked` or `outgoing`, as in the call list. |
| `call.durationSecs` | Length in seconds, or `null`. |
| `call.summary` | The receptionist's one-line summary, or `null`. |

Errors: 400 `bad_number`, `bad_cursor`, `bad_limit`.

### GET /api/status

`status.texting`: `true` only while texting is switched on.

### GET /api/counts

`counts.texts`: incoming texts not opened yet, for a badge. Always 0 while texting is off.

### GET /api/search?q=

While texting is on, texts are a source of their own: a text hit has `kind` and `matched` both `"text"`, `id` the text's id, and `number` the conversation to open.

```json
{
  "id": "t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e",
  "number": "+15555550123",
  "who": "Alex Example",
  "when": "2026-12-13T18:04:11.000Z",
  "kind": "text",
  "matched": "text",
  "snippet": { "text": "Can I get a quote for the fence?", "start": 12, "end": 17 }
}
```

## Notifications

An incoming text (texting on, from a number that is not blocked) sends one FCM data message to every registered phone:

```json
{ "hub_event": "text", "text_id": "t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e" }
```

No name, number or words ride in it.
Fetch `GET /api/texts/<text_id>`, show "New text from <contact name or formatted number>" with the words, and open the conversation on tap.
Each text notifies once, also when Telnyx delivers its webhook twice.
