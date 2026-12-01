package dev.n8builds.commshub.push

import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * What a Telnyx FCM data message means for the app.
 *
 * Telnyx sends data-only messages with two string fields:
 * - `message`: "Incoming call!" for a new call, or the cleanup messages
 *   "Missed call!" and "Answered Elsewhere".
 * - `metadata`: a JSON string with `call_id`, `caller_name`, `caller_number`,
 *   `voice_sdk_id` and a few routing fields. The SDK needs this exact string again
 *   when the app reconnects for the call (`TelnyxClient.connect(txPushMetaData = ...)`).
 */
sealed interface PushMessage {

    /** A new call. [metadataJson] is passed unchanged to the Telnyx SDK. */
    data class IncomingCall(
        val metadataJson: String,
        val pushCallId: String,
        val callerName: String?,
        val callerNumber: String?,
    ) : PushMessage

    /** The caller hung up, or the call timed out, before this phone answered. */
    data class MissedCall(
        val pushCallId: String?,
        val callerName: String?,
        val callerNumber: String?,
    ) : PushMessage

    /** Another device answered the call; stop ringing without showing a missed call. */
    data class AnsweredElsewhere(val pushCallId: String?) : PushMessage

    /** Not a Telnyx call message, or one the app cannot use. Never contains payload values. */
    data class Ignored(val reason: String) : PushMessage
}

object PushMessageParser {

    const val MISSED_CALL = "Missed call!"
    const val ANSWERED_ELSEWHERE = "Answered Elsewhere"

    private const val KEY_MESSAGE = "message"
    private const val KEY_METADATA = "metadata"

    fun parse(data: Map<String, String>): PushMessage {
        val metadataJson = data[KEY_METADATA]
            ?: return PushMessage.Ignored("no metadata field")
        val metadata = parseObject(metadataJson)
            ?: return PushMessage.Ignored("metadata is not a JSON object")

        val callId = metadata.string("call_id")
        val callerName = metadata.string("caller_name")
        val callerNumber = metadata.string("caller_number")

        return when (data[KEY_MESSAGE]?.trim()) {
            MISSED_CALL -> PushMessage.MissedCall(callId, callerName, callerNumber)
            ANSWERED_ELSEWHERE -> PushMessage.AnsweredElsewhere(callId)
            else -> {
                if (callId == null) {
                    PushMessage.Ignored("incoming call without call_id")
                } else {
                    PushMessage.IncomingCall(metadataJson, callId, callerName, callerNumber)
                }
            }
        }
    }

    private fun parseObject(json: String): JsonObject? = try {
        JsonParser.parseString(json).takeIf { it.isJsonObject }?.asJsonObject
    } catch (_: RuntimeException) {
        null
    }

    private fun JsonObject.string(key: String): String? {
        val element = get(key) ?: return null
        if (!element.isJsonPrimitive) return null
        return element.asString.trim().takeIf { it.isNotEmpty() }
    }
}
