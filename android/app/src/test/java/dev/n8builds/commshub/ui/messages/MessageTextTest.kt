package dev.n8builds.commshub.ui.messages

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageTextTest {

    private fun item(kind: CallKind, gist: String? = null, words: String? = null) = CallItem(
        id = "x", from = "+15555550101", name = "Alex Example", kind = kind, startedAt = "2026-12-10T10:00:00Z",
        durationSecs = 30, audio = AudioStatus.NONE, gist = gist, isSpam = false, seen = false, voicemailTranscript = words,
    )

    @Test
    fun `only receptionist calls and voicemails are messages`() {
        assertEquals(MessageType.RECEPTIONIST, MessageText.typeOf(item(CallKind.ASSISTANT)))
        assertEquals(MessageType.VOICEMAIL, MessageText.typeOf(item(CallKind.VOICEMAIL)))
        assertNull(MessageText.typeOf(item(CallKind.HUMAN)))
        assertNull(MessageText.typeOf(item(CallKind.MISSED)))
        assertNull(MessageText.typeOf(item(CallKind.OUTGOING)))
        assertNull(MessageText.typeOf(item(CallKind.BLOCKED)))
    }

    @Test
    fun `the chips narrow by type`() {
        val receptionist = item(CallKind.ASSISTANT)
        val voicemail = item(CallKind.VOICEMAIL)
        assertTrue(MessageFilter.ALL.matches(receptionist) && MessageFilter.ALL.matches(voicemail))
        assertTrue(MessageFilter.RECEPTIONIST.matches(receptionist))
        assertFalse(MessageFilter.RECEPTIONIST.matches(voicemail))
        assertTrue(MessageFilter.VOICEMAIL.matches(voicemail))
        assertFalse(MessageFilter.VOICEMAIL.matches(receptionist))
    }

    @Test
    fun `a receptionist row previews the summary and a voicemail row its words`() {
        assertEquals("Asked for a quote.", MessageText.preview(item(CallKind.ASSISTANT, gist = "Asked for a quote.", words = "ignored")))
        assertEquals("Call me back.", MessageText.preview(item(CallKind.VOICEMAIL, gist = "ignored", words = "Call  me\nback.")))
    }

    @Test
    fun `no summary or words means no preview`() {
        assertNull(MessageText.preview(item(CallKind.ASSISTANT)))
        assertNull(MessageText.preview(item(CallKind.VOICEMAIL, words = "  ")))
        assertNull(MessageText.preview(item(CallKind.HUMAN, gist = "x")))
    }

    @Test
    fun `a long preview is cut at a word with an ellipsis`() {
        val preview = MessageText.preview(item(CallKind.ASSISTANT, gist = "word ".repeat(100)))!!
        assertTrue(preview.endsWith("…"))
        assertTrue(preview.length <= MessageText.PREVIEW_CHARS + 1)
    }
}
