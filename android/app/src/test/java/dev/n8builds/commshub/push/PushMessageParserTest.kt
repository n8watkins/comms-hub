package dev.n8builds.commshub.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Payload shapes follow Telnyx's Android push docs and the SDK's `PushMetaData`
 * (`telnyx_rtc/.../model/PushMetaData.kt`): data fields `message` and `metadata`,
 * where `metadata` is a JSON string.
 */
class PushMessageParserTest {

    private val metadata = """
        {"caller_name":"Jane Doe","caller_number":"+15555550123","call_id":"8b5a4f62-1c2d-4e5f-9a7b-1234567890ab",
         "voice_sdk_id":"VSDK-abc","rtc_ip":"10.0.0.1","rtc_port":14938}
    """.trimIndent()

    @Test
    fun `incoming call keeps the metadata string unchanged for the SDK`() {
        val result = PushMessageParser.parse(mapOf("message" to "Incoming call!", "metadata" to metadata))
        assertEquals(
            PushMessage.IncomingCall(
                metadataJson = metadata,
                pushCallId = "8b5a4f62-1c2d-4e5f-9a7b-1234567890ab",
                callerName = "Jane Doe",
                callerNumber = "+15555550123",
            ),
            result,
        )
    }

    @Test
    fun `an unknown message text with metadata is treated as an incoming call`() {
        val result = PushMessageParser.parse(mapOf("metadata" to metadata))
        assertTrue(result is PushMessage.IncomingCall)
    }

    @Test
    fun `missed call cleanup`() {
        val result = PushMessageParser.parse(mapOf("message" to "Missed call!", "metadata" to metadata))
        assertEquals(
            PushMessage.MissedCall("8b5a4f62-1c2d-4e5f-9a7b-1234567890ab", "Jane Doe", "+15555550123"),
            result,
        )
    }

    @Test
    fun `answered elsewhere cleanup`() {
        val result = PushMessageParser.parse(mapOf("message" to "Answered Elsewhere", "metadata" to metadata))
        assertEquals(PushMessage.AnsweredElsewhere("8b5a4f62-1c2d-4e5f-9a7b-1234567890ab"), result)
    }

    @Test
    fun `cleanup messages tolerate surrounding whitespace`() {
        val result = PushMessageParser.parse(mapOf("message" to " Missed call! ", "metadata" to metadata))
        assertTrue(result is PushMessage.MissedCall)
    }

    @Test
    fun `blank and missing caller fields become null`() {
        val sparse = """{"call_id":"abc","caller_name":"  ","caller_number":null}"""
        val result = PushMessageParser.parse(mapOf("message" to "Incoming call!", "metadata" to sparse))
        assertEquals(PushMessage.IncomingCall(sparse, "abc", null, null), result)
    }

    @Test
    fun `messages that are not Telnyx calls are ignored`() {
        assertTrue(PushMessageParser.parse(emptyMap()) is PushMessage.Ignored)
        assertTrue(PushMessageParser.parse(mapOf("message" to "hello")) is PushMessage.Ignored)
        assertTrue(PushMessageParser.parse(mapOf("metadata" to "not json")) is PushMessage.Ignored)
        assertTrue(PushMessageParser.parse(mapOf("metadata" to "[1,2]")) is PushMessage.Ignored)
        assertTrue(PushMessageParser.parse(mapOf("metadata" to """{"caller_name":"x"}""")) is PushMessage.Ignored)
    }

    @Test
    fun `ignored reasons never echo payload values`() {
        val result = PushMessageParser.parse(mapOf("metadata" to """{"caller_number":"+15555550123"}"""))
        assertTrue(result is PushMessage.Ignored)
        assertTrue(!(result as PushMessage.Ignored).reason.contains("5555550123"))
    }
}
