package dev.n8builds.commshub.ui.messages

import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.ui.voicemail.VoicemailText

/** What kind of message a row is: the receptionist handled the call, or the caller left a recorded voicemail. */
enum class MessageType { RECEPTIONIST, VOICEMAIL }

/** The chips above the Messages list. They narrow the pages already loaded. */
enum class MessageFilter {
    ALL,
    RECEPTIONIST,
    VOICEMAIL,

    /** The people the owner texts with; offered only while texting is on. */
    TEXTS;

    fun matches(item: CallItem): Boolean = when (this) {
        ALL -> true
        RECEPTIONIST -> MessageText.typeOf(item) == MessageType.RECEPTIONIST
        VOICEMAIL -> MessageText.typeOf(item) == MessageType.VOICEMAIL
        TEXTS -> false
    }

    companion object {
        /** The chips, in order: Texts only while texting is on. */
        fun chips(texting: Boolean): List<MessageFilter> = if (texting) listOf(ALL, RECEPTIONIST, VOICEMAIL, TEXTS) else listOf(ALL, RECEPTIONIST, VOICEMAIL)
    }
}

/** Row and thread text for the Messages tab. Pure, so it is unit tested. */
object MessageText {

    /** The type of a row, or null for a call that is not a message (the server's `messages` filter never sends one). */
    fun typeOf(item: CallItem): MessageType? = when (item.kind) {
        CallKind.ASSISTANT -> MessageType.RECEPTIONIST
        CallKind.VOICEMAIL -> MessageType.VOICEMAIL
        else -> null
    }

    /**
     * The two lines under a row: the receptionist's summary, or the start of the voicemail's words.
     * Null when the server has neither yet (the row says so).
     */
    fun preview(item: CallItem): String? = when (typeOf(item)) {
        MessageType.RECEPTIONIST -> item.gist?.let { VoicemailText.preview(it, PREVIEW_CHARS) }
        MessageType.VOICEMAIL -> VoicemailText.preview(item.voicemailTranscript, PREVIEW_CHARS)
        null -> null
    }

    /** About two lines on a small phone; the row cuts the rest with an ellipsis. */
    const val PREVIEW_CHARS = 160
}
