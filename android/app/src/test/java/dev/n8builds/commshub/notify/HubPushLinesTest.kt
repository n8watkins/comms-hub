package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.CallHistoryParser
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.data.TFP_LINE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The `line_id` the Worker adds to message, voicemail and meeting-hold pushes while the account has two or more lines. */
class HubPushLinesTest {

    @Test
    fun `message, voicemail and hold pushes carry the line id`() {
        assertEquals(
            HubPush.Message("call-1", voicemail = false, lineId = "techforpros"),
            HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "call-1", "line_id" to "techforpros")),
        )
        assertEquals(
            HubPush.Message("call-1", voicemail = true, lineId = "n8builds"),
            HubPushParser.parse(mapOf("hub_event" to "voicemail", "call_id" to "call-1", "line_id" to "n8builds")),
        )
        assertEquals(
            HubPush.MeetingHold("bk_1", "call-1", "techforpros"),
            HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "booking_id" to "bk_1", "call_id" to "call-1", "line_id" to "techforpros")),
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
         "seen":false,"line":{"id":"techforpros","name":"techforpros.com","numberLast4":"0188","icon":{"x1":"https://example.test/brand/tfp-tile-48.png"}}}}
        """.trimIndent(),
    )!!

    @Test
    fun `the notification's line is the push's, else the fetched call's`() {
        val fromPush = NotificationDecisions.message(HubPush.Message("call-1", false, "n8builds"), true, true, detail) as NotifyDecision.Show
        assertEquals("n8builds", fromPush.content.lineId)
        val fromCall = NotificationDecisions.message(HubPush.Message("call-1", false), true, true, detail) as NotifyDecision.Show
        assertEquals(TFP_LINE.id, fromCall.content.lineId)
    }

    @Test
    fun `a message whose fetch failed still names the line the push gave`() {
        val shown = NotificationDecisions.message(HubPush.Message("call-1", true, "techforpros"), true, true, null) as NotifyDecision.Show
        assertEquals("techforpros", shown.content.lineId)
    }

    @Test
    fun `a hold names its line from the push or the meeting`() {
        val meeting = Meeting(
            id = "bk_1", status = MeetingStatus.PENDING, kind = MeetingKind.CALL, startsAt = "2026-12-14T17:30:00Z", endsAt = null,
            guestName = "Alex Example", reason = "Quote", callId = "call-1", callerNumber = "+15555550101", line = TFP_LINE,
        )
        val fromMeeting = NotificationDecisions.hold(HubPush.MeetingHold("bk_1", "call-1"), true, true, listOf(meeting)) as NotifyDecision.Show
        assertEquals("techforpros", fromMeeting.content.lineId)
        val fromPush = NotificationDecisions.hold(HubPush.MeetingHold("bk_1", "call-1", "n8builds"), true, true, listOf(meeting)) as NotifyDecision.Show
        assertEquals("n8builds", fromPush.content.lineId)
    }
}
