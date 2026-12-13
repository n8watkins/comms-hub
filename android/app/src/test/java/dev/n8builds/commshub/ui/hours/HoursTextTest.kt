package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.hub.HubError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HoursTextTest {
    @Test
    fun `times read like a phone clock`() {
        assertEquals("12:00 AM", HoursText.time(0))
        assertEquals("9:00 AM", HoursText.time(9 * 60))
        assertEquals("12:00 PM", HoursText.time(12 * 60))
        assertEquals("12:30 PM", HoursText.time(12 * 60 + 30))
        assertEquals("5:05 PM", HoursText.time(17 * 60 + 5))
        assertEquals("11:59 PM", HoursText.time(23 * 60 + 59))
    }

    @Test
    fun `a window reads from to, and the end of the day is midnight`() {
        assertEquals("9:00 AM to 5:00 PM", HoursText.window(RingWindow(540, 1020)))
        assertEquals("8:00 PM to Midnight", HoursText.window(RingWindow(1200, 1440)))
    }

    @Test
    fun `days are named from Monday`() {
        assertEquals("Monday", HoursText.dayName(0))
        assertEquals("Sunday", HoursText.dayName(6))
    }

    @Test
    fun `problems are sorted into the three wordings`() {
        assertEquals(HoursProblem.OFFLINE, HoursText.problem(HubError.NoNetwork))
        assertEquals(HoursProblem.UNREACHABLE, HoursText.problem(HubError.Unreachable))
        assertEquals(HoursProblem.OTHER, HoursText.problem(HubError.Refused("bad_settings", "x")))
    }

    @Test
    fun `a refusal brings the server's own sentence`() {
        assertEquals("Monday has ring windows that overlap. Nothing was changed.", HoursText.refusal(HubError.Refused("bad_settings", "Monday has ring windows that overlap. Nothing was changed.")))
        assertNull(HoursText.refusal(HubError.Unreachable))
        assertNull(HoursText.refusal(HubError.Refused("x", " ")))
    }
}
