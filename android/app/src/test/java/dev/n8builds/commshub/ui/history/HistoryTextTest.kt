package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.hub.HubError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

class HistoryTextTest {

    private fun item(
        name: String? = null,
        from: String? = "+15555550100",
        kind: CallKind = CallKind.HUMAN,
        audio: AudioStatus = AudioStatus.NONE,
    ) = CallItem("c1", from, name, kind, "2026-03-04T15:42:00Z", 65, audio, null, false, true)

    @Test
    fun `title is the name, else the formatted number, else unknown`() {
        assertEquals("Test Contact", HistoryText.title(item(name = "Test Contact"), "Unknown caller"))
        assertEquals("(555) 555-0100", HistoryText.title(item(), "Unknown caller"))
        assertEquals("Unknown caller", HistoryText.title(item(from = null), "Unknown caller"))
    }

    @Test
    fun `the number goes under a name only`() {
        assertEquals("(555) 555-0100", HistoryText.numberLine(item(name = "Test Contact")))
        assertNull(HistoryText.numberLine(item()))
        assertNull(HistoryText.numberLine(item(name = "Test Contact", from = null)))
    }

    @Test
    fun `every kind has an outcome`() {
        assertEquals(Outcome.ANSWERED, HistoryText.outcome(CallKind.HUMAN))
        assertEquals(Outcome.MISSED, HistoryText.outcome(CallKind.MISSED))
        assertEquals(Outcome.VOICEMAIL, HistoryText.outcome(CallKind.VOICEMAIL))
        assertEquals(Outcome.RECEPTIONIST, HistoryText.outcome(CallKind.ASSISTANT))
        assertEquals(Outcome.BLOCKED, HistoryText.outcome(CallKind.BLOCKED))
        assertEquals(Outcome.OTHER, HistoryText.outcome(CallKind.OTHER))
    }

    @Test
    fun `a recording marker shows for ready and saving audio`() {
        assertTrue(HistoryText.hasAudio(item(audio = AudioStatus.READY)))
        assertTrue(HistoryText.hasAudio(item(audio = AudioStatus.SAVING)))
        assertFalse(HistoryText.hasAudio(item(audio = AudioStatus.NONE)))
    }

    @Test
    fun `durations read as minutes and seconds`() {
        assertEquals("1:05", HistoryText.duration(65))
        assertEquals("0:07", HistoryText.duration(7))
        assertEquals("1:02:03", HistoryText.duration(3723))
        assertNull(HistoryText.duration(0))
        assertNull(HistoryText.duration(null))
    }

    @Test
    fun `clock never goes negative`() {
        assertEquals("0:00", HistoryText.clock(-5))
        assertEquals("12:30", HistoryText.clock(750_000))
    }

    private val zone = ZoneId.of("UTC")
    private val now = Instant.parse("2026-03-04T20:00:00Z")

    private fun whenOf(startedAt: String) = HistoryText.whenText(startedAt, now, zone, Locale.US)

    @Test
    fun `today shows the time`() {
        val w = whenOf("2026-03-04T15:42:00Z")!!
        assertEquals(DayKind.TODAY, w.day)
        assertTrue(w.label, w.label.contains("3:42"))
    }

    @Test
    fun `yesterday and the days before`() {
        assertEquals(DayKind.YESTERDAY, whenOf("2026-03-03T23:59:00Z")!!.day)
        val weekday = whenOf("2026-03-01T10:00:00Z")!!
        assertEquals(DayKind.WEEKDAY, weekday.day)
        assertEquals("Sunday", weekday.label)
    }

    @Test
    fun `older calls show a date, with the year when it is another year`() {
        assertEquals(WhenText(DayKind.DATE, "Feb 20"), whenOf("2026-02-20T10:00:00Z"))
        assertEquals(WhenText(DayKind.DATE, "Dec 31, 2025"), whenOf("2025-12-31T10:00:00Z"))
    }

    @Test
    fun `the day is the phone's day, not the server's`() {
        val late = HistoryText.whenText("2026-03-04T03:00:00Z", now, ZoneId.of("America/Los_Angeles"), Locale.US)!!
        // 03:00 UTC on the 4th is the evening of the 3rd in Los Angeles; now (20:00 UTC) is the 4th there.
        assertEquals(DayKind.YESTERDAY, late.day)
    }

    @Test
    fun `an unreadable time gives nothing`() {
        assertNull(whenOf("not a time"))
        assertNull(HistoryText.fullWhen("", zone, Locale.US))
    }

    @Test
    fun `the full time has the date and the clock`() {
        val text = HistoryText.fullWhen("2026-03-04T15:42:00Z", zone, Locale.US)!!
        assertTrue(text, text.contains("Mar 4, 2026"))
        assertTrue(text, text.contains("3:42"))
    }

    @Test
    fun `a failed mark read is told to the owner except for a signed-out session`() {
        assertTrue(HistoryText.seenFailureShown(HubError.NoNetwork))
        assertTrue(HistoryText.seenFailureShown(HubError.Refused("x", "y")))
        assertFalse(HistoryText.seenFailureShown(HubError.SessionRevoked))
    }

    @Test
    fun `problems are told apart`() {
        assertEquals(ProblemKind.OFFLINE, HistoryText.problem(HubError.NoNetwork))
        assertEquals(ProblemKind.UNREACHABLE, HistoryText.problem(HubError.Unreachable))
        assertEquals(ProblemKind.OTHER, HistoryText.problem(HubError.Refused("x", "y")))
    }

    @Test
    fun `days group as today, yesterday and older dates`() {
        val zone = ZoneId.of("UTC")
        val now = Instant.parse("2026-03-04T10:00:00Z")
        assertEquals(DayKind.TODAY, HistoryText.dayOf("2026-03-04T01:00:00Z", now, zone)?.kind)
        assertEquals(DayKind.YESTERDAY, HistoryText.dayOf("2026-03-03T23:59:00Z", now, zone)?.kind)
        assertEquals(DayKind.DATE, HistoryText.dayOf("2026-03-01T12:00:00Z", now, zone)?.kind)
        assertNull(HistoryText.dayOf("not a time", now, zone))
        val older = HistoryText.dayOf("2026-03-01T12:00:00Z", now, zone)!!
        assertEquals("Sunday, Mar 1", HistoryText.dateHeading(older.date, now, zone, Locale.US))
        val lastYear = HistoryText.dayOf("2025-12-24T12:00:00Z", now, zone)!!
        assertEquals("Wednesday, Dec 24, 2025", HistoryText.dateHeading(lastYear.date, now, zone, Locale.US))
        assertEquals("3:42 PM", HistoryText.timeOfDay("2026-03-04T15:42:00Z", zone, Locale.US)?.replace(' ', ' '))
    }

    @Test
    fun `direction and avatar letter follow the call`() {
        assertEquals(Direction.OUTGOING, HistoryText.direction(CallKind.OUTGOING))
        assertEquals(Direction.MISSED, HistoryText.direction(CallKind.MISSED))
        assertEquals(Direction.INCOMING, HistoryText.direction(CallKind.VOICEMAIL))
        assertEquals("T", HistoryText.avatarLetter(item(name = "test contact")))
        assertNull(HistoryText.avatarLetter(item(name = "+15555550100")))
        assertNull(HistoryText.avatarLetter(item()))
    }

    @Test
    fun `filters keep only their kind`() {
        assertTrue(CallFilter.ALL.matches(item()))
        assertTrue(CallFilter.MISSED.matches(item(kind = CallKind.MISSED)))
        assertFalse(CallFilter.MISSED.matches(item(kind = CallKind.VOICEMAIL)))
    }

    @Test
    fun `seek bar maths stays inside the recording`() {
        assertEquals(0f, PlaybackMath.fraction(5, 0), 0f)
        assertEquals(0.5f, PlaybackMath.fraction(500, 1000), 0f)
        assertEquals(1f, PlaybackMath.fraction(2000, 1000), 0f)
        assertEquals(250L, PlaybackMath.position(0.25f, 1000))
        assertEquals(1000L, PlaybackMath.position(3f, 1000))
        assertEquals(0L, PlaybackMath.position(-1f, 1000))
        assertEquals(0L, PlaybackMath.position(0.5f, 0))
    }
}
