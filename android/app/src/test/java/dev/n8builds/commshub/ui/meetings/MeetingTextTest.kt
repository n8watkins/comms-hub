package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.hub.HubError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

class MeetingTextTest {
    private val zone = ZoneId.of("UTC")
    private val now = Instant.parse("2026-12-10T12:00:00Z")

    private fun meeting(starts: String?, ends: String?) =
        Meeting("b1", MeetingStatus.CONFIRMED, MeetingKind.CALL, starts, ends, "Alex Example", null, null, null)

    @Test
    fun `days are today, tomorrow or a date`() {
        assertEquals(MeetingDay.Today, MeetingText.dayOf("2026-12-10T18:00:00Z", now, zone))
        assertEquals(MeetingDay.Tomorrow, MeetingText.dayOf("2026-12-11T09:00:00Z", now, zone))
        assertEquals(MeetingDay.On(LocalDate.of(2026, 12, 14)), MeetingText.dayOf("2026-12-14T09:00:00Z", now, zone))
    }

    @Test
    fun `a hold with no time is undated and one that just began still counts as today`() {
        assertEquals(MeetingDay.Undated, MeetingText.dayOf(null, now, zone))
        assertEquals(MeetingDay.Undated, MeetingText.dayOf("garbage", now, zone))
        assertEquals(MeetingDay.Today, MeetingText.dayOf("2026-12-10T08:00:00Z", now, zone))
    }

    @Test
    fun `the day follows the phone's zone`() {
        val west = ZoneId.of("America/Los_Angeles")
        // 03:00 UTC on the 11th is the evening of the 10th in Los Angeles.
        assertEquals(MeetingDay.Today, MeetingText.dayOf("2026-12-11T03:00:00Z", now, west))
    }

    @Test
    fun `length reads minutes and hours`() {
        assertEquals("30 min", MeetingText.length(meeting("2026-12-11T15:00:00Z", "2026-12-11T15:30:00Z")))
        assertEquals("1 h", MeetingText.length(meeting("2026-12-11T15:00:00Z", "2026-12-11T16:00:00Z")))
        assertEquals("1 h 30 min", MeetingText.length(meeting("2026-12-11T15:00:00Z", "2026-12-11T16:30:00Z")))
    }

    @Test
    fun `no length without a usable end`() {
        assertNull(MeetingText.length(meeting("2026-12-11T15:00:00Z", null)))
        assertNull(MeetingText.length(meeting("2026-12-11T15:00:00Z", "2026-12-11T15:00:00Z")))
        assertNull(MeetingText.length(meeting("2026-12-11T15:00:00Z", "2026-12-11T14:00:00Z")))
        assertNull(MeetingText.length(meeting(null, "2026-12-11T14:00:00Z")))
    }

    @Test
    fun `an unreadable time gives no text`() {
        assertNull(MeetingText.timeOfDay("garbage", zone, java.util.Locale.US))
        assertNull(MeetingText.fullWhen(null, zone, java.util.Locale.US))
    }

    @Test
    fun `a refused decision shows the server's sentence and other failures show none`() {
        assertEquals("It was already declined.", MeetingText.refusal(HubError.Refused("already_decided", "It was already declined.")))
        assertEquals("Google is not connected.", MeetingText.refusal(HubError.NotSetUp("Google is not connected.")))
        assertNull(MeetingText.refusal(HubError.Refused("x", " ")))
        assertNull(MeetingText.refusal(HubError.NoNetwork))
        assertNull(MeetingText.refusal(HubError.Unreachable))
    }
}
