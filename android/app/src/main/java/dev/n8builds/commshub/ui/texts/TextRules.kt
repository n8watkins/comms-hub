package dev.n8builds.commshub.ui.texts

import dev.n8builds.commshub.call.DialDecision
import dev.n8builds.commshub.call.DialPolicy
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.data.TextStatus

/** Why the compose box is switched off for a number. */
enum class ComposeBlock {
    /** The person texted STOP. */
    OPTED_OUT,

    /** The number is on the block list. */
    BLOCKED,

    /** Not a US or Canadian number (a short code, an international or premium number): the server refuses it. */
    NOT_US_CA,
}

/** What the line under an outgoing text says. */
enum class SendLabel { SENDING, SENT, DELIVERED, UNCONFIRMED, NOT_SENT, NOT_DELIVERED }

/** The rules of the texting screens, as pure functions so they are unit tested. */
object TextRules {

    /**
     * Why the owner cannot text [number] now, or null when he can. The order is the server's: blocked and opted out are
     * refused before anything is sent, and only US and Canadian numbers are texted (the same list as calls, DialPolicy).
     */
    fun composeBlock(number: String, optedOut: Boolean?, blocked: Boolean): ComposeBlock? = when {
        DialPolicy.check(number) !is DialDecision.Place || !number.startsWith("+1") -> ComposeBlock.NOT_US_CA
        blocked -> ComposeBlock.BLOCKED
        optedOut == true -> ComposeBlock.OPTED_OUT
        else -> null
    }

    /** The label for a server text the owner sent; null for an incoming one. */
    fun label(text: TextMessage): SendLabel? {
        if (text.direction != TextDirection.OUTGOING) return null
        return when (text.status) {
            TextStatus.SENDING, TextStatus.QUEUED -> SendLabel.SENDING
            TextStatus.SENT, TextStatus.RECEIVED, TextStatus.OTHER -> SendLabel.SENT
            TextStatus.DELIVERED -> SendLabel.DELIVERED
            TextStatus.UNCONFIRMED -> SendLabel.UNCONFIRMED
            TextStatus.FAILED -> SendLabel.NOT_DELIVERED
        }
    }

    /** The label for a text still on its way from this phone (or not sent). */
    fun label(text: OutgoingText): SendLabel = when {
        text.sent != null -> label(text.sent) ?: SendLabel.SENT
        text.failure != null -> SendLabel.NOT_SENT
        else -> SendLabel.SENDING
    }

    /** Whether a label always shows (a problem, or a text on its way), not only under the newest text the owner sent. */
    fun alwaysShown(label: SendLabel): Boolean =
        label == SendLabel.NOT_SENT || label == SendLabel.NOT_DELIVERED || label == SendLabel.SENDING || label == SendLabel.UNCONFIRMED

    /** The reason under "Not sent": the server's own sentence for a refusal, or "no internet". */
    fun failureDetail(failure: SendFailure?): FailureDetail? = when (failure) {
        null -> null
        is SendFailure.Unknown -> if (failure.offline) FailureDetail.Offline else null
        is SendFailure.Refused -> failure.message?.let { FailureDetail.Server(it) }
    }
}

sealed interface FailureDetail {
    data object Offline : FailureDetail
    data class Server(val message: String) : FailureDetail
}
