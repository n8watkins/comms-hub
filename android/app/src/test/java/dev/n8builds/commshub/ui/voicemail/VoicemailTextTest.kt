package dev.n8builds.commshub.ui.voicemail

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoicemailTextTest {

    private fun item(recording: Int?, call: Int?) = CallItem(
        "vm", "+15555550101", null, CallKind.VOICEMAIL, "2026-01-01T00:00:00Z", call, AudioStatus.READY, null, false, false, recording,
    )

    @Test
    fun `no words give no preview`() {
        assertNull(VoicemailText.preview(null))
        assertNull(VoicemailText.preview("  \n "))
    }

    @Test
    fun `short words are kept and whitespace is flattened`() {
        assertEquals("Hello there, call me back.", VoicemailText.preview("Hello  there,\ncall me back."))
    }

    @Test
    fun `long words are cut at a word end with an ellipsis`() {
        val long = "word ".repeat(100)
        val preview = VoicemailText.preview(long, 20)!!
        assertTrue(preview.endsWith("…"))
        assertEquals("word word word word…", preview)
    }

    @Test
    fun `the length is the recording length, else the call length`() {
        assertEquals("0:42", VoicemailText.length(item(42, 50)))
        assertEquals("0:50", VoicemailText.length(item(null, 50)))
        assertNull(VoicemailText.length(item(null, null)))
        assertNull(VoicemailText.length(item(0, null)))
    }
}
