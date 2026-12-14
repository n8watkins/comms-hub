package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.TextingParser

/**
 * A Comms Hub Worker notification push (worker/src/push/notify.ts), as opposed to a Telnyx call push.
 *
 * The Worker sends FCM data messages with string fields only:
 * - `hub_event`: `message` (a receptionist conversation where the caller spoke), `voicemail` or `meeting_hold`;
 * - `call_id`: the call's session id;
 * - `booking_id`: the hold's id, for `meeting_hold`;
 * - `text_id`: the text's id, for `text` (an incoming text, only while texting is on).
 *
 * Nothing private rides in the push: the app fetches who and what over its authenticated API.
 */
sealed interface HubPush {
    /** A receptionist conversation ([voicemail] false) or a voicemail waiting in Messages. */
    data class Message(val callId: String, val voicemail: Boolean, val lineId: String? = null) : HubPush

    /** A meeting hold waiting for the owner's Confirm or Decline. */
    data class MeetingHold(val bookingId: String, val callId: String?, val lineId: String? = null) : HubPush

    /** An incoming text (`hub_event: text`, `text_id`); sent only while texting is on (docs/texting-api.md). */
    data class Text(val textId: String) : HubPush
}

object HubPushParser {
    const val KEY_EVENT = "hub_event"
    const val KEY_CALL = "call_id"
    const val KEY_BOOKING = "booking_id"
    const val KEY_TEXT = "text_id"

    /** The business line the item came in on; the Worker sends it only while the account has two or more lines. */
    const val KEY_LINE = "line_id"
    private val LINE_ID = Regex("^[a-z0-9][a-z0-9-]{0,39}$")

    /** True when the data message is the Worker's, not Telnyx's; the messaging service routes on it first. */
    fun isHubPush(data: Map<String, String>): Boolean = data.containsKey(KEY_EVENT)

    /** The push, or null when it is not one this version understands (an unknown type, or ids of the wrong shape). */
    fun parse(data: Map<String, String>): HubPush? {
        val callId = data[KEY_CALL]?.trim()?.takeIf { CALL_ID.matches(it) }
        val lineId = data[KEY_LINE]?.trim()?.takeIf { LINE_ID.matches(it) }
        return when (data[KEY_EVENT]?.trim()) {
            "message" -> callId?.let { HubPush.Message(it, voicemail = false, lineId = lineId) }
            "voicemail" -> callId?.let { HubPush.Message(it, voicemail = true, lineId = lineId) }
            "meeting_hold" -> data[KEY_BOOKING]?.trim()?.takeIf { BOOKING_ID.matches(it) }?.let { HubPush.MeetingHold(it, callId, lineId) }
            "text" -> data[KEY_TEXT]?.trim()?.takeIf { TextingParser.isTextId(it) }?.let { HubPush.Text(it) }
            else -> null
        }
    }

    /** The server's call session ids (`isSessionId` in worker/src/links.ts) and booking ids (as MeetingsParser accepts them). */
    private val CALL_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
    private val BOOKING_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
}
