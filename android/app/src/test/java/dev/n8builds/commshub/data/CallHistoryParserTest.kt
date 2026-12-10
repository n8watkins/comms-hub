package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallHistoryParserTest {

    private val listBody = """
        {"calls":[
          {"id":"call-1","from":"+15555550100","name":"Caller Id","contact":{"name":"Test Contact","organization":null,"personal":false},
           "kind":"assistant","startedAt":"2026-01-02T15:04:05.000Z","durationSecs":75,"audio":"ready","gist":"Asked about hours.","isSpam":false,"seen":false},
          {"id":"call-2","from":null,"name":null,"contact":null,"kind":"missed","startedAt":"2026-01-01T10:00:00.000Z","durationSecs":null,"audio":"none","gist":null,"isSpam":true,"seen":true},
          {"id":"call-3","from":"+15555550101","kind":"surprise","startedAt":"2026-01-01T09:00:00.000Z"}
        ],"nextCursor":"abc_DEF-123"}
    """.trimIndent()

    @Test
    fun `reads a page of calls`() {
        val page = CallHistoryParser.page(listBody)!!
        assertEquals(listOf("call-1", "call-2", "call-3"), page.calls.map { it.id })
        assertEquals("abc_DEF-123", page.nextCursor)
        val first = page.calls[0]
        assertEquals("+15555550100", first.from)
        assertEquals("Test Contact", first.name)
        assertEquals(CallKind.ASSISTANT, first.kind)
        assertEquals(75, first.durationSecs)
        assertEquals(AudioStatus.READY, first.audio)
        assertFalse(first.seen)
    }

    @Test
    fun `a contact name wins over the caller id name, and a withheld number stays null`() {
        val page = CallHistoryParser.page(listBody)!!
        assertEquals("Test Contact", page.calls[0].name)
        assertNull(page.calls[1].from)
        assertNull(page.calls[1].name)
        assertTrue(page.calls[1].isSpam)
        assertEquals(CallKind.MISSED, page.calls[1].kind)
    }

    @Test
    fun `unknown kinds and missing fields get safe defaults`() {
        val third = CallHistoryParser.page(listBody)!!.calls[2]
        assertEquals(CallKind.OTHER, third.kind)
        assertEquals(AudioStatus.NONE, third.audio)
        assertTrue("a missing seen flag counts as seen", third.seen)
        assertNull(third.durationSecs)
    }

    @Test
    fun `a call the owner placed shows the number called, so Call back calls them and not the business line`() {
        val body = """{"calls":[{"id":"out-1","from":"+15555550199","to":"+15555550123","kind":"outgoing",
            "direction":"outgoing","startedAt":"2026-01-01T09:00:00.000Z","durationSecs":60,"outgoingResult":"connected"}],"nextCursor":null}"""
        val call = CallHistoryParser.page(body)!!.calls.single()
        assertEquals(CallKind.OUTGOING, call.kind)
        assertEquals("+15555550123", call.from)
    }

    @Test
    fun `a row that cannot be read is dropped, not fatal`() {
        val body = """{"calls":[{"kind":"human"},{"id":"../x","startedAt":"2026-01-01T00:00:00Z"},{"id":"ok-1","startedAt":"2026-01-01T00:00:00Z","kind":"human"}],"nextCursor":null}"""
        val page = CallHistoryParser.page(body)!!
        assertEquals(listOf("ok-1"), page.calls.map { it.id })
        assertNull(page.nextCursor)
    }

    @Test
    fun `a cursor with odd characters is ignored`() {
        val page = CallHistoryParser.page("""{"calls":[],"nextCursor":"a b&c"}""")!!
        assertNull(page.nextCursor)
    }

    @Test
    fun `garbage is not a page`() {
        assertNull(CallHistoryParser.page(null))
        assertNull(CallHistoryParser.page("<html>"))
        assertNull(CallHistoryParser.page("""{"nope":1}"""))
    }

    @Test
    fun `reads one call in full`() {
        val body = """
            {"call":{"id":"call-1","from":"+15555550100","name":null,"contact":null,"kind":"voicemail","startedAt":"2026-01-02T15:04:05.000Z",
             "durationSecs":20,"audio":"ready","gist":"x","isSpam":false,"seen":true,"voicemailTranscript":"Please call me back.",
             "summary":{"gist":"They want a call back.","nextStep":"Call them.","facts":[{"label":"Topic","value":"Pricing"},{"label":"","value":"dropped"}],"missing":[],"blockFirst":false,"spokenLanguage":null},
             "transcript":[{"role":"assistant","text":"Hello.","at":null},{"role":"caller","text":"Hi.","at":null},{"role":"other","text":"?","at":null},{"role":"caller","text":"","at":null}]}}
        """.trimIndent()
        val detail = CallHistoryParser.detail(body)!!
        assertEquals("They want a call back.", detail.summary)
        assertEquals("Call them.", detail.nextStep)
        assertEquals(listOf(CallFact("Topic", "Pricing")), detail.facts)
        assertEquals("Please call me back.", detail.voicemailTranscript)
        assertEquals(
            listOf(TranscriptLine.Speaker.RECEPTIONIST, TranscriptLine.Speaker.CALLER, TranscriptLine.Speaker.OTHER),
            detail.transcript.map { it.speaker },
        )
        assertEquals(CallKind.VOICEMAIL, detail.item.kind)
    }

    @Test
    fun `a call without a summary still reads`() {
        val detail = CallHistoryParser.detail("""{"call":{"id":"c1","startedAt":"2026-01-02T15:04:05Z","kind":"human","summary":null,"transcript":[]}}""")
        assertNotNull(detail)
        assertNull(detail!!.summary)
        assertTrue(detail.facts.isEmpty())
    }

    @Test
    fun `the audio address and header carry the session`() {
        val session = TEST_SESSION
        assertEquals("https://hub.example.test/api/calls/call-1/audio", CallAudio.url("https://hub.example.test", "call-1"))
        assertEquals(mapOf("Authorization" to "Bearer ${session.token}"), CallAudio.headers(session))
    }
}
