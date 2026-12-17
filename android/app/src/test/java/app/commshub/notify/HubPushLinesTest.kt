package app.commshub.notify

import app.commshub.data.CallHistoryParser
import app.commshub.data.Meeting
import app.commshub.data.MeetingKind
import app.commshub.data.MeetingStatus
import app.commshub.data.SECOND_LINE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The `line_id` the Worker adds to message, voicemail and meeting-hold pushes while the account has two or more lines. */
class HubPushLinesTest {

    @Test
    fun `message, voicemail and hold pushes carry the line id`() {
        assertEquals(
            HubPush.Message("call-1", voicemail = false, lineId = "second"),
            HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "call-1", "line_id" to "second")),
        )
        assertEquals(
            HubPush.Message("call-1", voicemail = true, lineId = "main"),
            HubPushParser.parse(mapOf("hub_event" to "voicemail", "call_id" to "call-1", "line_id" to "main")),
        )
        assertEquals(
            HubPush.MeetingHold("bk_1", "call-1", "second"),
            HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "booking_id" to "bk_1", "call_id" to "call-1", "line_id" to "second")),
        )
    }

    @Test
    fun `a push without a line id, or with one that is not a line id, has no line`() {
        assertNull((HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "call-1")) as HubPush.Message).lineId)
        assertNull(
            (HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "call-1", "line_id" to "Bad Line!")) as HubPush.Message).lineId,
        )
    }

    private val detail = CallHistoryParser.detail(
        """
        {"call":{"id":"call-1","from":"+15555550101","name":"Alex Example","kind":"assistant","startedAt":"2026-12-12T17:00:00Z",
         "seen":false,"line":{"id":"second","name":"Second line","numberLast4":"0188","icon":{"x1":"https://example.test/brand/comms-tile-48.png"}}}}
        """.trimIndent(),
    )!!

    @Test
    fun `the notification's line is the push's, else the fetched call's`() {
        val fromPush = NotificationDecisions.message(HubPush.Message("call-1", false, "main"), true, true, detail) as NotifyDecision.Show
        assertEquals("main", fromPush.content.lineId)
        val fromCall = NotificationDecisions.message(HubPush.Message("call-1", false), true, true, detail) as NotifyDecision.Show
        assertEquals(SECOND_LINE.id, fromCall.content.lineId)
    }

    @Test
    fun `a message whose fetch failed still names the line the push gave`() {
        val shown = NotificationDecisions.message(HubPush.Message("call-1", true, "second"), true, true, null) as NotifyDecision.Show
        assertEquals("second", shown.content.lineId)
    }

    @Test
    fun `a hold names its line from the push or the meeting`() {
        val meeting = Meeting(
            id = "bk_1", status = MeetingStatus.PENDING, kind = MeetingKind.CALL, startsAt = "2026-12-14T17:30:00Z", endsAt = null,
            guestName = "Alex Example", reason = "Quote", callId = "call-1", callerNumber = "+15555550101", line = SECOND_LINE,
        )
        val fromMeeting = NotificationDecisions.hold(HubPush.MeetingHold("bk_1", "call-1"), true, true, listOf(meeting)) as NotifyDecision.Show
        assertEquals("second", fromMeeting.content.lineId)
        val fromPush = NotificationDecisions.hold(HubPush.MeetingHold("bk_1", "call-1", "main"), true, true, listOf(meeting)) as NotifyDecision.Show
        assertEquals("main", fromPush.content.lineId)
    }
}
