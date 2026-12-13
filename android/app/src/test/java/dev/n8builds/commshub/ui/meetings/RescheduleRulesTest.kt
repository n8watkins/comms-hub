package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.Locale

class RescheduleRulesTest {
    private val la = ZoneId.of("America/Los_Angeles")
    private val now = Instant.parse("2026-12-11T18:00:00Z")
    private fun meeting(startsAt: String?) = Meeting("m", MeetingStatus.CONFIRMED, MeetingKind.CALL, startsAt, null, "Alex Example", null, null, null)

    @Test
    fun `the pickers open on the meeting's own day and time in the owner's zone`() {
        assertEquals(LocalDateTime.of(2026, 12, 12, 7, 30), RescheduleRules.initial(meeting("2026-12-12T15:30:00Z"), la))
        assertEquals(null, RescheduleRules.initial(meeting(null), la))
    }

    @Test
    fun `the date picker value round trips the day`() {
        val date = LocalDate.of(2026, 12, 12)
        assertEquals(date, RescheduleRules.dateOfPicker(RescheduleRules.pickerMillis(date)))
    }

    @Test
    fun `only today and later can be picked, in the owner's zone`() {
        // 18:00 UTC on Dec 11 is 10:00 on Dec 11 in Los Angeles.
        assertFalse(RescheduleRules.selectable(RescheduleRules.pickerMillis(LocalDate.of(2026, 12, 10)), now, la))
        assertTrue(RescheduleRules.selectable(RescheduleRules.pickerMillis(LocalDate.of(2026, 12, 11)), now, la))
        assertTrue(RescheduleRules.selectable(RescheduleRules.pickerMillis(LocalDate.of(2026, 12, 12)), now, la))
    }

    @Test
    fun `a picked day and clock time become one instant in the owner's zone`() {
        assertEquals(Instant.parse("2026-12-14T18:15:00Z"), RescheduleRules.combine(LocalDate.of(2026, 12, 14), 10, 15, la))
        // Daylight saving: the same clock time is an hour earlier in UTC in July.
        assertEquals(Instant.parse("2026-07-14T17:15:00Z"), RescheduleRules.combine(LocalDate.of(2026, 7, 14), 10, 15, la))
    }

    @Test
    fun `the same time, a past time and a later time`() {
        val m = meeting("2026-12-12T15:30:00Z")
        assertEquals(RescheduleCheck.SAME_AS_NOW, RescheduleRules.check(m, Instant.parse("2026-12-12T15:30:00Z"), now))
        assertEquals(RescheduleCheck.IN_THE_PAST, RescheduleRules.check(m, Instant.parse("2026-12-11T17:59:59Z"), now))
        assertEquals(RescheduleCheck.IN_THE_PAST, RescheduleRules.check(m, now, now))
        assertEquals(RescheduleCheck.OK, RescheduleRules.check(m, Instant.parse("2026-12-12T16:00:00Z"), now))
        // A meeting with no time cannot equal anything.
        assertEquals(RescheduleCheck.OK, RescheduleRules.check(meeting(null), Instant.parse("2026-12-12T16:00:00Z"), now))
    }

    @Test
    fun `the summary words carry the weekday, the year only when it is not this year, and a whole time`() {
        val text = RescheduleRules.dayAndTime(Instant.parse("2026-12-12T15:30:00Z"), now, la, Locale.US)
        assertEquals("Saturday, Dec 12 at 7:30 AM", text)
        val next = RescheduleRules.dayAndTime(Instant.parse("2027-01-12T15:30:00Z"), now, la, Locale.US)
        assertEquals("Tuesday, Jan 12, 2027 at 7:30 AM", next)
    }
}
