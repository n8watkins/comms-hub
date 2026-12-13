package dev.n8builds.commshub.notify

import android.content.Context
import android.content.Intent
import dev.n8builds.commshub.data.TextingParser
import dev.n8builds.commshub.ui.MainActivity
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Where a tap on a notification leads. */
sealed interface OpenTarget {
    /** One message, opened in its thread on the Messages tab. */
    data class Message(val callId: String) : OpenTarget

    /** The Meetings tab; with [askDecline] the decline question for that hold is shown at once. */
    data class Meeting(val bookingId: String, val askDecline: Boolean) : OpenTarget

    /** A text: that person's history and texts; with no [number] (its fetch failed), the texts on the Messages tab. */
    data class Texts(val number: String?) : OpenTarget
}

/**
 * Hands a notification tap to the screens. [MainActivity] passes every intent to [read]; it switches to the target's
 * tab, and the tab's screen takes the target with [consume] once it has acted on it.
 */
class NotificationOpens {
    private val _pending = MutableStateFlow<OpenTarget?>(null)
    val pending: StateFlow<OpenTarget?> = _pending.asStateFlow()

    /** Takes the target out of a notification's intent, once: a rotation must not open it again. */
    fun read(intent: Intent?) {
        val target = targetOf(intent) ?: return
        intent?.removeExtra(EXTRA_OPEN)
        _pending.value = target
    }

    /** The screen has opened [target]. */
    fun consume(target: OpenTarget) {
        _pending.compareAndSet(target, null)
    }

    companion object {
        const val EXTRA_OPEN = "dev.n8builds.commshub.extra.OPEN_FROM_NOTIFICATION"
        private const val EXTRA_CALL = "dev.n8builds.commshub.extra.NOTIFICATION_CALL_ID"
        private const val EXTRA_BOOKING = "dev.n8builds.commshub.extra.NOTIFICATION_BOOKING_ID"
        private const val OPEN_MESSAGE = "message"
        private const val OPEN_MEETING = "meeting"
        private const val OPEN_DECLINE = "decline"
        private const val EXTRA_NUMBER = "dev.n8builds.commshub.extra.NOTIFICATION_NUMBER"
        private const val OPEN_TEXT = "text"

        fun messageIntent(context: Context, callId: String): Intent =
            base(context, OPEN_MESSAGE).putExtra(EXTRA_CALL, callId)

        fun textIntent(context: Context, number: String?): Intent =
            base(context, OPEN_TEXT).apply { if (number != null) putExtra(EXTRA_NUMBER, number) }

        fun meetingIntent(context: Context, bookingId: String, askDecline: Boolean): Intent =
            base(context, if (askDecline) OPEN_DECLINE else OPEN_MEETING).putExtra(EXTRA_BOOKING, bookingId)

        private fun base(context: Context, kind: String): Intent =
            Intent(context, MainActivity::class.java)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra(EXTRA_OPEN, kind)

        fun targetOf(intent: Intent?): OpenTarget? = targetOf(
            intent?.getStringExtra(EXTRA_OPEN),
            intent?.getStringExtra(EXTRA_CALL),
            intent?.getStringExtra(EXTRA_BOOKING),
            intent?.getStringExtra(EXTRA_NUMBER),
        )

        /** Pure, so it is unit tested: the kind and ids from a notification intent's extras. */
        fun targetOf(kind: String?, callId: String?, bookingId: String?, number: String? = null): OpenTarget? = when (kind) {
            OPEN_MESSAGE -> callId?.takeIf { it.isNotBlank() }?.let { OpenTarget.Message(it) }
            OPEN_MEETING -> bookingId?.takeIf { it.isNotBlank() }?.let { OpenTarget.Meeting(it, askDecline = false) }
            OPEN_DECLINE -> bookingId?.takeIf { it.isNotBlank() }?.let { OpenTarget.Meeting(it, askDecline = true) }
            OPEN_TEXT -> OpenTarget.Texts(number?.takeIf { TextingParser.isPartyNumber(it) })
            else -> null
        }
    }
}
