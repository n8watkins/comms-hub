package dev.n8builds.commshub.notify

import dev.n8builds.commshub.push.PushMessage
import dev.n8builds.commshub.push.PushMessageParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HubPushParserTest {

    @Test
    fun `a message push becomes a receptionist message`() {
        val data = mapOf("hub_event" to "message", "call_id" to "abc_123.x-9")
        assertTrue(HubPushParser.isHubPush(data))
        assertEquals(HubPush.Message("abc_123.x-9", voicemail = false), HubPushParser.parse(data))
        // Session ids are letters, digits and . _ - only (isSessionId in worker/src/links.ts).
        assertNull(HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "v3:abc")))
    }

    @Test
    fun `a voicemail push becomes a voicemail message`() {
        assertEquals(
            HubPush.Message("call-1", voicemail = true),
            HubPushParser.parse(mapOf("hub_event" to "voicemail", "call_id" to "call-1")),
        )
    }

    @Test
    fun `a meeting hold push carries the booking and the call`() {
        assertEquals(
            HubPush.MeetingHold("bk_1", "call-1"),
            HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "booking_id" to "bk_1", "call_id" to "call-1")),
        )
        assertEquals(HubPush.MeetingHold("bk_1", null), HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "booking_id" to "bk_1")))
    }

    @Test
    fun `unknown types and bad ids are ignored`() {
        assertNull(HubPushParser.parse(mapOf("hub_event" to "text", "call_id" to "call-1")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "message")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "message", "call_id" to "../calls")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "call_id" to "call-1")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "booking_id" to "a b")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "meeting_hold", "booking_id" to "x".repeat(65))))
    }

    @Test
    fun `a Telnyx call push is not a hub push, and a hub push is not a call`() {
        val telnyx = mapOf("message" to "Incoming call!", "metadata" to "{}")
        assertFalse(HubPushParser.isHubPush(telnyx))
        val hub = mapOf("hub_event" to "message", "call_id" to "call-1")
        assertTrue(PushMessageParser.parse(hub) is PushMessage.Ignored)
    }
}
