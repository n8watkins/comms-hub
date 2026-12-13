package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.hub.HubError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HoursTextTest {
    @Test
    fun `times read like a phone clock, short, and never split before AM or PM`() {
        assertEquals("9 AM", HoursText.time(9 * 60))
        assertEquals("12 PM", HoursText.time(12 * 60))
        assertEquals("12:30 PM", HoursText.time(12 * 60 + 30))
        assertEquals("5:05 PM", HoursText.time(17 * 60 + 5))
        assertEquals("11:59 PM", HoursText.time(23 * 60 + 59))
        assertEquals("12:30 AM", HoursText.time(30))
    }

    @Test
    fun `midnight is a word, at either end of the day`() {
        assertEquals("Midnight", HoursText.time(0))
        assertEquals("Midnight", HoursText.time(RingWindow.DAY_MINUTES))
    }

    @Test
    fun `days are named from Monday, and the circles get one letter`() {
        assertEquals("Monday", HoursText.dayName(0))
        assertEquals("Sunday", HoursText.dayName(6))
        assertEquals("M", HoursText.dayLetter(0))
        assertEquals("S", HoursText.dayLetter(6))
    }

    @Test
    fun `a set of days reads as a word when there is one`() {
        assertEquals(DaysShape.EveryDay, HoursText.days(listOf(6, 5, 4, 3, 2, 1, 0)))
        assertEquals(DaysShape.Weekdays, HoursText.days(listOf(0, 1, 2, 3, 4)))
        assertEquals(DaysShape.Weekends, HoursText.days(listOf(6, 5)))
        assertEquals(DaysShape.Some("Mon, Wed, Fri"), HoursText.days(listOf(4, 0, 2)))
        assertEquals(DaysShape.Some("Sun"), HoursText.days(listOf(6)))
    }

    @Test
    fun `problems are sorted into the three wordings`() {
        assertEquals(HoursProblem.OFFLINE, HoursText.problem(HubError.NoNetwork))
        assertEquals(HoursProblem.UNREACHABLE, HoursText.problem(HubError.Unreachable))
        assertEquals(HoursProblem.OTHER, HoursText.problem(HubError.Refused("bad_settings", "x")))
    }

    @Test
    fun `a refusal brings the server's own sentence`() {
        assertEquals("\"Shop\" needs at least one day. Nothing was changed.", HoursText.refusal(HubError.Refused("bad_settings", "\"Shop\" needs at least one day. Nothing was changed.")))
        assertNull(HoursText.refusal(HubError.Unreachable))
        assertNull(HoursText.refusal(HubError.Refused("x", " ")))
    }
}
