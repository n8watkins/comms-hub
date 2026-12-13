package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MeetingChangeParserTest {
    private val booking = """{"id":"bk1","status":"confirmed","kind":"call","startsAt":"2026-12-12T15:30:00.000Z","endsAt":"2026-12-12T16:00:00.000Z","guestName":"Alex Example","hasGuestEmail":true,"emailIsNew":false,"reason":"Quote","expiresAt":null,"callId":null,"callerNumber":"+15555550101"}"""

    @Test
    fun `an accepted change carries the meeting and the server's sentence about the caller`() {
        val change = MeetingChangeParser.changed("""{"booking":$booking,"callerNotice":"The caller is not told automatically. Call them back to let them know."}""")!!
        assertEquals("bk1", change.meeting.id)
        assertEquals(MeetingStatus.CONFIRMED, change.meeting.status)
        assertEquals("+15555550101", change.meeting.callerNumber)
        assertEquals("The caller is not told automatically. Call them back to let them know.", change.callerNotice)
    }

    @Test
    fun `a cancelled booking reads as not confirmed`() {
        val change = MeetingChangeParser.changed("""{"booking":${booking.replace("confirmed", "cancelled")},"callerNotice":"x"}""")!!
        assertEquals(MeetingStatus.OTHER, change.meeting.status)
    }

    @Test
    fun `a missing or blank notice is null so the screen supplies its own`() {
        assertNull(MeetingChangeParser.changed("""{"booking":$booking}""")!!.callerNotice)
        assertNull(MeetingChangeParser.changed("""{"booking":$booking,"callerNotice":"  "}""")!!.callerNotice)
        assertNull(MeetingChangeParser.changed("""{"booking":$booking,"callerNotice":5}""")!!.callerNotice)
    }

    @Test
    fun `an answer without a readable booking is not an accepted change`() {
        assertNull(MeetingChangeParser.changed(null))
        assertNull(MeetingChangeParser.changed("not json"))
        assertNull(MeetingChangeParser.changed("""{"callerNotice":"x"}"""))
        assertNull(MeetingChangeParser.changed("""{"booking":{"id":"has spaces","status":"confirmed"}}"""))
    }

    @Test
    fun `the reschedule body is one startsAt`() {
        assertEquals("""{"startsAt":"2026-12-12T15:30:00Z"}""", MeetingChangeParser.rescheduleBody("2026-12-12T15:30:00Z"))
    }
}
