package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MeetingsParserTest {

    private val body = """
        {"bookings":[
          {"id":"b_1","status":"confirmed","kind":"call","startsAt":"2026-12-11T15:30:00.000Z","endsAt":"2026-12-11T16:00:00.000Z",
           "guestName":"Alex Example","hasGuestEmail":true,"emailIsNew":false,"reason":"Quote for next week","expiresAt":null,
           "callId":"call-1","callerNumber":"+15555550101"},
          {"id":"b_2","status":"pending","kind":"in_person","startsAt":null,"endsAt":null,"guestName":"","reason":"",
           "callId":null,"callerNumber":"not a number"},
          {"status":"pending"},
          "junk"
        ]}
    """.trimIndent()

    @Test
    fun `reads the upcoming meetings and drops rows it cannot read`() {
        val list = MeetingsParser.list(body)!!
        assertEquals(listOf("b_1", "b_2"), list.map { it.id })
        val first = list[0]
        assertEquals(MeetingStatus.CONFIRMED, first.status)
        assertEquals(MeetingKind.CALL, first.kind)
        assertEquals("Alex Example", first.guestName)
        assertEquals("Quote for next week", first.reason)
        assertEquals("call-1", first.callId)
        assertEquals("+15555550101", first.callerNumber)
    }

    @Test
    fun `a hold with no time, name, reason or valid number gets safe defaults`() {
        val hold = MeetingsParser.list(body)!![1]
        assertEquals(MeetingStatus.PENDING, hold.status)
        assertEquals(MeetingKind.IN_PERSON, hold.kind)
        assertNull(hold.startsAt)
        assertEquals("", hold.guestName)
        assertNull(hold.reason)
        assertNull(hold.callId)
        assertNull(hold.callerNumber)
    }

    @Test
    fun `an unreadable answer is no list`() {
        assertNull(MeetingsParser.list(null))
        assertNull(MeetingsParser.list("not json"))
        assertNull(MeetingsParser.list("""{"other":[]}"""))
        assertEquals(emptyList<Meeting>(), MeetingsParser.list("""{"bookings":[]}"""))
    }

    @Test
    fun `a call detail carries its booking`() {
        val detail = CallHistoryParser.detail(
            """{"call":{"id":"call-1","from":"+15555550101","kind":"assistant","startedAt":"2026-12-10T10:00:00.000Z",
               "booking":{"id":"b_1","status":"confirmed","kind":"call","startsAt":"2026-12-11T15:30:00.000Z","endsAt":null,
               "guestName":"Alex Example","reason":"Quote","callId":"call-1","callerNumber":"+15555550101"},
               "summary":{"gist":"Booked a call.","nextStep":"","facts":[]},"transcript":[]}}""",
        )!!
        val booking = detail.booking!!
        assertEquals("2026-12-11T15:30:00.000Z", booking.startsAt)
        assertEquals(MeetingStatus.CONFIRMED, booking.status)
    }

    @Test
    fun `a call without a booking has none`() {
        val detail = CallHistoryParser.detail(
            """{"call":{"id":"call-2","kind":"missed","startedAt":"2026-12-10T10:00:00.000Z","booking":null}}""",
        )!!
        assertNull(detail.booking)
    }

    @Test
    fun `reads the booking a confirm or decline answers with`() {
        val answer = """{"booking":{"id":"b_1","status":"confirmed","kind":"call","startsAt":"2026-12-11T15:30:00.000Z","guestName":"Alex Example","callId":"call-1"}}"""
        val meeting = MeetingsParser.decided(answer)!!
        assertEquals("b_1", meeting.id)
        assertEquals(MeetingStatus.CONFIRMED, meeting.status)
        assertNull(MeetingsParser.decided("""{"booking":"x"}"""))
        assertNull(MeetingsParser.decided(null))
    }
}
