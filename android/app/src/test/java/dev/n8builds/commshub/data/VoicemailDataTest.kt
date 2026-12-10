package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoicemailDataTest {

    private val body = """
        {"calls":[
          {"id":"vm-1","from":"+15555550101","name":"Test Caller","kind":"voicemail","startedAt":"2026-01-02T15:04:05.000Z",
           "durationSecs":50,"recordingSecs":42,"audio":"ready","gist":null,"isSpam":false,"seen":false,
           "voicemailTranscript":"  Hi, this is a test message.  "},
          {"id":"vm-2","from":"+15555550102","kind":"voicemail","startedAt":"2026-01-01T10:00:00.000Z","audio":"ready","seen":true,
           "recordingSecs":"soon","voicemailTranscript":"   "}
        ],"nextCursor":null}
    """.trimIndent()

    @Test
    fun `the list reads the voicemail length and words`() {
        val calls = CallHistoryParser.page(body)!!.calls
        assertEquals(42, calls[0].recordingSecs)
        assertEquals("Hi, this is a test message.", calls[0].voicemailTranscript?.trim())
        assertFalse(calls[0].seen)
    }

    @Test
    fun `a missing or odd length or blank words read as none`() {
        val second = CallHistoryParser.page(body)!!.calls[1]
        assertNull(second.recordingSecs)
        assertNull(second.voicemailTranscript)
    }

    @Test
    fun `the detail says whether the number is blocked`() {
        fun detail(blocked: String) = CallHistoryParser.detail(
            """{"call":{"id":"vm-1","startedAt":"2026-01-02T15:04:05.000Z","kind":"voicemail"$blocked}}""",
        )!!
        assertTrue(detail(""","blocked":true""").blocked)
        assertFalse(detail(""","blocked":false""").blocked)
        assertFalse("an older server never blocks by accident", detail("").blocked)
    }

    @Test
    fun `the voicemail copy lives beside the call copy and keeps the length but not the words`() {
        val store = MemoryStore()
        val calls = CallListCache(FakeCipher(), store)
        val voicemail = CallListCache(FakeCipher(), store, CallListCache.VOICEMAIL_KEY)
        val item = CallHistoryParser.page(body)!!.calls[0]
        voicemail.save("dev-1", listOf(item))
        assertNull(calls.load("dev-1"))
        val saved = voicemail.load("dev-1")!!.single()
        assertEquals(42, saved.recordingSecs)
        assertNull("the words are private and are not kept on the phone", saved.voicemailTranscript)
        assertFalse(store.values.values.any { it.contains("test message") })
        voicemail.clear()
        assertNull(voicemail.load("dev-1"))
    }
}
