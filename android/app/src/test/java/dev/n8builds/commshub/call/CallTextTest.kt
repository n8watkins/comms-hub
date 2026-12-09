package dev.n8builds.commshub.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallTextTest {

    private fun call(number: String?, name: String?) = CallSession(
        localId = "l",
        direction = CallDirection.INCOMING,
        remoteNumber = number,
        remoteName = name,
        phase = CallPhase.Ringing,
    )

    @Test
    fun `a real caller name is shown with the number underneath`() {
        val c = call("+15555550123", "Jane Doe")
        assertEquals("Jane Doe", CallText.displayName(c))
        assertEquals("(555) 555-0123", CallText.secondaryLine(c))
    }

    @Test
    fun `a name that is just the number shows the formatted number once`() {
        val c = call("+15555550123", "15555550123")
        assertEquals("(555) 555-0123", CallText.displayName(c))
        assertNull(CallText.secondaryLine(c))
    }

    @Test
    fun `no name and no number`() {
        assertNull(CallText.displayName(call(null, " ")))
    }

    @Test
    fun `durations`() {
        assertEquals("00:00", CallText.formatDuration(0))
        assertEquals("02:15", CallText.formatDuration(135))
        assertEquals("1:00:01", CallText.formatDuration(3601))
    }
}
