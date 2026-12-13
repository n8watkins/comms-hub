package dev.n8builds.commshub.data

import dev.n8builds.commshub.data.TextingFixtures.ALEX
import dev.n8builds.commshub.data.TextingFixtures.SENT_ID
import dev.n8builds.commshub.data.TextingFixtures.TEXT_ID
import dev.n8builds.commshub.data.TextingFixtures.textJson
import dev.n8builds.commshub.hub.HubError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every response of docs/texting-api.md, read as the app reads it. */
class TextingParserTest {

    private val contact = """{"name":"Alex Example","organization":"Example Plumbing","personal":false}"""

    @Test
    fun `a text reads every field`() {
        val text = TextingParser.single("""{"text":${textJson()}}""")!!
        assertEquals(TEXT_ID, text.id)
        assertEquals(TextDirection.INCOMING, text.direction)
        assertEquals(ALEX, text.number)
        assertEquals("Hi, is Tuesday still good?", text.text)
        assertEquals(TextStatus.RECEIVED, text.status)
        assertEquals("2026-12-13T18:04:11.000Z", text.at)
        assertEquals(1, text.parts)
        assertFalse(text.read)
        assertNull(text.media)
        assertNull(text.error)
    }

    @Test
    fun `every status is read, and an unknown one is other`() {
        val statuses = mapOf(
            "received" to TextStatus.RECEIVED, "sending" to TextStatus.SENDING, "queued" to TextStatus.QUEUED,
            "sent" to TextStatus.SENT, "delivered" to TextStatus.DELIVERED, "failed" to TextStatus.FAILED,
            "unconfirmed" to TextStatus.UNCONFIRMED, "bounced" to TextStatus.OTHER,
        )
        statuses.forEach { (wire, status) ->
            assertEquals(wire, status, TextingParser.single("""{"text":${textJson(direction = "outgoing", status = wire)}}""")?.status)
        }
    }

    @Test
    fun `a picture message and a failure reason are read`() {
        val json = textJson(
            direction = "outgoing",
            status = "failed",
            text = "Picture message",
            media = """{"count":2,"types":["image/jpeg"]}""",
            error = """{"code":"40002","message":"The carrier blocked the message as spam."}""",
        )
        val text = TextingParser.single("""{"text":$json}""")!!
        assertEquals(TextMedia(2, listOf("image/jpeg")), text.media)
        assertEquals(TextError("40002", "The carrier blocked the message as spam."), text.error)
    }

    @Test
    fun `line breaks and markup stay as typed`() {
        val words = "Line one\nLine two <b>not bold</b>"
        assertEquals(words, TextingParser.single("""{"text":${textJson(text = words)}}""")?.text)
    }

    @Test
    fun `a short code is a party, anything else is not`() {
        assertEquals("72345", TextingParser.single("""{"text":${textJson(number = "72345")}}""")?.number)
        assertNull(TextingParser.single("""{"text":${textJson(number = "5555550123")}}"""))
        assertNull(TextingParser.single("""{"text":${textJson(id = "t_nothex")}}"""))
        assertNull(TextingParser.single("""{"text":${textJson().replace("\"incoming\"", "\"sideways\"")}}"""))
        assertNull(TextingParser.single("""{"nope":1}"""))
        assertNull(TextingParser.single("not json"))
    }

    @Test
    fun `a text without a read flag counts as read`() {
        val json = textJson().replace(",\"read\":false", "")
        assertTrue(TextingParser.single("""{"text":$json}""")!!.read)
    }

    @Test
    fun `the conversations list`() {
        val body = """{"conversations":[{"number":"$ALEX","name":"Alex Example","contact":$contact,"lastMessage":${textJson()},
            "unread":1,"optedOut":false,"blocked":false},{"number":"bad"}],"nextCursor":null}"""
        val page = TextingParser.conversations(body)!!
        assertEquals(1, page.conversations.size)
        val row = page.conversations.single()
        assertEquals("Alex Example", row.name)
        assertEquals(PersonContact("Alex Example", "Example Plumbing", false), row.contact)
        assertEquals(TEXT_ID, row.lastMessage?.id)
        assertEquals(1, row.unread)
        assertFalse(row.optedOut)
        assertNull(page.nextCursor)
    }

    @Test
    fun `a conversation without a contact has no name`() {
        val body = """{"conversations":[{"number":"$ALEX","name":null,"contact":null,"lastMessage":null,"unread":0,"optedOut":true,"blocked":true}],"nextCursor":"abc_-1"}"""
        val page = TextingParser.conversations(body)!!
        val row = page.conversations.single()
        assertNull(row.name)
        assertTrue(row.optedOut && row.blocked)
        assertEquals("abc_-1", page.nextCursor)
    }

    @Test
    fun `a broken cursor is dropped, so paging stops instead of looping`() {
        assertNull(TextingParser.conversations("""{"conversations":[],"nextCursor":"a b"}""")!!.nextCursor)
    }

    @Test
    fun `one conversation, newest first`() {
        val body = """{"conversation":{"number":"$ALEX","name":"Alex Example","contact":$contact,"optedOut":false,"blocked":false,"unread":1},
            "messages":[${textJson(id = SENT_ID, direction = "outgoing", status = "delivered", read = true)},${textJson()}],
            "nextCursor":"MjAyNi0xMi0xM1QxNzo1OTowMC4wMDBafHRfMDAx"}"""
        val thread = TextingParser.thread(body)!!
        assertEquals("Alex Example", thread.conversation.name)
        assertEquals(listOf(SENT_ID, TEXT_ID), thread.messages.map { it.id })
        assertEquals("MjAyNi0xMi0xM1QxNzo1OTowMC4wMDBafHRfMDAx", thread.nextCursor)
    }

    @Test
    fun `a number with no texts is an empty conversation`() {
        val body = """{"conversation":{"number":"$ALEX","name":null,"contact":null,"optedOut":false,"blocked":false,"unread":0},"messages":[],"nextCursor":null}"""
        assertEquals(emptyList<TextMessage>(), TextingParser.thread(body)!!.messages)
    }

    @Test
    fun `a sent text, new or replayed`() {
        val sent = """{"text":${textJson(id = SENT_ID, direction = "outgoing", status = "queued", read = true)},"replayed":false}"""
        val first = TextingParser.send(201, sent) as SendAnswer.Sent
        assertEquals(SENT_ID, first.text.id)
        assertFalse(first.replayed)
        val again = TextingParser.send(200, sent.replace("\"replayed\":false", "\"replayed\":true")) as SendAnswer.Sent
        assertTrue(again.replayed)
    }

    @Test
    fun `every send refusal keeps its code, message and text`() {
        val codes = listOf(
            400 to "bad_body", 400 to "bad_idempotency_key", 400 to "bad_number", 400 to "number_not_allowed", 400 to "empty_text",
            400 to "text_too_long", 403 to "number_blocked", 403 to "opted_out", 404 to "texting_off", 409 to "send_in_progress",
            422 to "idempotency_key_reused", 429 to "daily_cap_reached", 429 to "number_cap_reached", 503 to "texting_not_set_up",
        )
        codes.forEach { (status, code) ->
            val answer = TextingParser.send(status, """{"error":{"code":"$code","message":"Plain sentence."}}""") as SendAnswer.Refused
            assertEquals(code, answer.code)
            assertEquals(status, answer.status)
            assertEquals("Plain sentence.", answer.message)
            assertNull(answer.text)
        }
    }

    @Test
    fun `refusals that carry the stored text keep it`() {
        val unconfirmed = """{"error":{"code":"send_unconfirmed","message":"Not known."},"text":${textJson(id = SENT_ID, direction = "outgoing", status = "sending", read = true)}}"""
        val refused = """{"error":{"code":"telnyx_refused","message":"Refused."},"text":${textJson(id = SENT_ID, direction = "outgoing", status = "failed", read = true)}}"""
        assertEquals(TextStatus.SENDING, (TextingParser.send(502, unconfirmed) as SendAnswer.Refused).text?.status)
        assertEquals(TextStatus.FAILED, (TextingParser.send(502, refused) as SendAnswer.Refused).text?.status)
    }

    @Test
    fun `an answer without a body is a refusal by status`() {
        val answer = TextingParser.send(502, null) as SendAnswer.Refused
        assertEquals("http_502", answer.code)
        assertNull(answer.message)
    }

    @Test
    fun `the person history with calls and texts`() {
        val body = """{"person":{"number":"$ALEX","name":"Alex Example","contact":$contact,"blocked":false,"optedOut":false},"texting":true,
            "items":[{"type":"text","at":"2026-12-13T18:06:00.000Z","text":${textJson(at = "2026-12-13T18:06:00.000Z")}},
            {"type":"call","at":"2026-12-12T16:30:00.000Z","call":{"id":"example-call-session-0001","kind":"assistant","direction":"incoming","durationSecs":95,"summary":"Asked for a quote on a bathroom remodel."}},
            {"type":"fax","at":"2026-12-11T16:30:00.000Z"}],"nextCursor":null}"""
        val history = TextingParser.history(body)!!
        assertEquals(Person(ALEX, "Alex Example", PersonContact("Alex Example", "Example Plumbing", false), false, false), history.person)
        assertTrue(history.texting)
        assertEquals(2, history.items.size)
        val call = history.items[1] as HistoryItem.Call
        // The contract's example id ("v3:...") has a colon; real ids are Telnyx session UUIDs, read by the call list's rule.
        assertEquals("example-call-session-0001", call.call.id)
        assertEquals(CallKind.ASSISTANT, call.call.kind)
        assertEquals(95, call.call.durationSecs)
        assertEquals("Asked for a quote on a bathroom remodel.", call.call.summary)
        assertEquals("text:$TEXT_ID", history.items[0].key)
        assertNull(history.nextCursor)
    }

    @Test
    fun `the person history while texting is off`() {
        val body = """{"person":{"number":"$ALEX","name":null,"contact":null,"blocked":true,"optedOut":null},"texting":false,
            "items":[{"type":"call","at":"2026-12-12T16:30:00.000Z","call":{"id":"c-1","kind":"outgoing","direction":"outgoing","durationSecs":null,"summary":null}}],
            "nextCursor":"cursor1"}"""
        val history = TextingParser.history(body)!!
        assertFalse(history.texting)
        assertNull(history.person.optedOut)
        assertTrue(history.person.blocked)
        val call = (history.items.single() as HistoryItem.Call).call
        assertTrue(call.outgoing)
        assertNull(call.durationSecs)
        assertEquals("cursor1", history.nextCursor)
    }

    @Test
    fun `every call kind of the history`() {
        val kinds = mapOf(
            "assistant" to CallKind.ASSISTANT, "human" to CallKind.HUMAN, "voicemail" to CallKind.VOICEMAIL,
            "missed" to CallKind.MISSED, "blocked" to CallKind.BLOCKED, "outgoing" to CallKind.OUTGOING, "new" to CallKind.OTHER,
        )
        kinds.forEach { (wire, kind) ->
            val item = TextingParser.historyItem(
                com.google.gson.JsonParser.parseString("""{"type":"call","at":"2026-12-12T16:30:00.000Z","call":{"id":"c-1","kind":"$wire"}}""").asJsonObject,
            ) as HistoryItem.Call
            assertEquals(kind, item.call.kind)
        }
    }

    @Test
    fun `a history in another shape is not read`() {
        assertNull(TextingParser.history("""{"items":[]}"""))
        assertNull(TextingParser.history("""{"person":{"number":"$ALEX"}}"""))
        assertNull(TextingParser.history(null))
    }

    @Test
    fun `texting_off and a missing route are told apart`() {
        assertTrue(TextingErrors.isTextingOff(HubError.Refused("texting_off", "Texting is off.")))
        assertFalse(TextingErrors.isTextingOff(HubError.Refused("not_found", "No such route.")))
        assertTrue(TextingErrors.isMissingRoute(HubError.Refused("not_found", "No such route.")))
        assertTrue(TextingErrors.isMissingRoute(HubError.Refused("http_404", "The server refused the request (404).")))
        assertFalse(TextingErrors.isMissingRoute(HubError.Refused("bad_number", "Not a number.")))
        assertFalse(TextingErrors.isMissingRoute(HubError.Unreachable))
    }
}
