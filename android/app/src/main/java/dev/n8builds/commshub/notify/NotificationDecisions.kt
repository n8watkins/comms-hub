package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.meetings.MeetingText
import dev.n8builds.commshub.ui.voicemail.VoicemailText

/** Why a push did not become a notification. */
enum class SkipReason {
    /** The owner switched notifications off for the app (or never allowed them). */
    NOT_ALLOWED,

    /** Signed out: there is nobody to tell. */
    SIGNED_OUT,

    /** He already read the message, in the app or in the Hub. */
    ALREADY_READ,

    /** The hold was already confirmed, declined or expired. */
    ALREADY_DECIDED,

    /** Texting is switched off on the server: no texting notification of any kind. */
    TEXTING_OFF,
}

/**
 * What a text notification says. [number] opens the conversation; null (the fetch failed) opens the Messages tab.
 * [who] is the contact's name or the formatted number; [words] the text on one line.
 */
data class TextContent(val textId: String, val number: String?, val who: String?, val words: String?)

/** What a message notification says. Null fields mean the fetch failed: the notification uses a generic line. */
data class MessageContent(
    val callId: String,
    val voicemail: Boolean,
    val who: String?,
    val summary: String?,
    /** The business line it came in on (the push's `line_id`, else the fetched call's line); null when unknown. */
    val lineId: String? = null,
)

/** What a meeting-hold notification says; null fields as for [MessageContent]. */
data class HoldContent(
    val bookingId: String,
    val callId: String?,
    val guest: String?,
    val startsAt: String?,
    val reason: String?,
    val lineId: String? = null,
)

sealed interface NotifyDecision<out T> {
    data class Show<T>(val content: T) : NotifyDecision<T>
    data class Skip(val reason: SkipReason) : NotifyDecision<Nothing>
}

/** What happened to a Confirm sent from a notification, for the notification's new text. */
sealed interface HoldOutcome {
    data object Confirming : HoldOutcome
    data object Confirmed : HoldOutcome

    /** Someone decided it before this tap (the Hub, the email link, the expiry); [message] is the server's sentence. */
    data class AlreadyDecided(val message: String?) : HoldOutcome

    /** Signed out, so nothing was sent. */
    data object SignedOut : HoldOutcome

    /** It did not go through; [message] is the server's own sentence when it gave one. The buttons come back. */
    data class Failed(val message: String?, val offline: Boolean) : HoldOutcome
}

/**
 * Every choice the notifications make, as pure functions so they are unit tested: whether to show a push, what it
 * says, and what a Confirm from the notification turned into.
 */
object NotificationDecisions {

    /** One line of summary at most this long; the notification cuts the rest with an ellipsis. */
    const val SUMMARY_CHARS = 120

    /**
     * A message: shown unless notifications are off or the owner already read it. [detail] is the fetched call, or null
     * when the fetch failed (then the notification is generic, never silent).
     */
    fun message(push: HubPush.Message, notificationsAllowed: Boolean, signedIn: Boolean, detail: CallDetail?): NotifyDecision<MessageContent> {
        if (!notificationsAllowed) return NotifyDecision.Skip(SkipReason.NOT_ALLOWED)
        if (!signedIn) return NotifyDecision.Skip(SkipReason.SIGNED_OUT)
        if (detail == null) return NotifyDecision.Show(MessageContent(push.callId, push.voicemail, who = null, summary = null, lineId = push.lineId))
        val item = detail.item
        if (item.seen) return NotifyDecision.Skip(SkipReason.ALREADY_READ)
        val voicemail = item.kind == CallKind.VOICEMAIL || (item.kind != CallKind.ASSISTANT && push.voicemail)
        val who = item.name?.takeIf { it.isNotBlank() } ?: item.from?.let(PhoneNumbers::formatForDisplay)
        val words = if (voicemail) detail.voicemailTranscript ?: item.voicemailTranscript else detail.summary ?: item.gist
        return NotifyDecision.Show(MessageContent(push.callId, voicemail, who, oneLine(words), lineId = push.lineId ?: item.line?.id))
    }

    /**
     * A meeting hold: shown while it still waits for the owner. [holds] is the fetched upcoming list, or null when the
     * fetch failed (then the notification is generic, with its buttons: the server refuses a stale decision anyway).
     */
    fun hold(push: HubPush.MeetingHold, notificationsAllowed: Boolean, signedIn: Boolean, holds: List<Meeting>?): NotifyDecision<HoldContent> {
        if (!notificationsAllowed) return NotifyDecision.Skip(SkipReason.NOT_ALLOWED)
        if (!signedIn) return NotifyDecision.Skip(SkipReason.SIGNED_OUT)
        if (holds == null) return NotifyDecision.Show(HoldContent(push.bookingId, push.callId, guest = null, startsAt = null, reason = null, lineId = push.lineId))
        val meeting = holds.firstOrNull { it.id == push.bookingId }
        if (meeting == null || meeting.status != MeetingStatus.PENDING) return NotifyDecision.Skip(SkipReason.ALREADY_DECIDED)
        return NotifyDecision.Show(
            HoldContent(
                bookingId = meeting.id,
                callId = meeting.callId ?: push.callId,
                guest = meeting.guestName.takeIf { it.isNotBlank() },
                startsAt = meeting.startsAt?.takeIf { MeetingText.parse(it) != null },
                reason = oneLine(meeting.reason),
                lineId = push.lineId ?: meeting.line?.id,
            ),
        )
    }

    /**
     * An incoming text: shown while texting is on, unless the owner already read it. [text] is the fetched text and [name]
     * the contact's name for its number, each null when its fetch failed (then the notification says less, never nothing).
     */
    fun text(push: HubPush.Text, notificationsAllowed: Boolean, signedIn: Boolean, textingOn: Boolean, text: TextMessage?, name: String?): NotifyDecision<TextContent> {
        if (!notificationsAllowed) return NotifyDecision.Skip(SkipReason.NOT_ALLOWED)
        if (!signedIn) return NotifyDecision.Skip(SkipReason.SIGNED_OUT)
        if (!textingOn) return NotifyDecision.Skip(SkipReason.TEXTING_OFF)
        if (text == null) return NotifyDecision.Show(TextContent(push.textId, number = null, who = null, words = null))
        // Only incoming texts are pushed; anything else, or one opened already, is not news.
        if (text.direction != TextDirection.INCOMING || text.read) return NotifyDecision.Skip(SkipReason.ALREADY_READ)
        val who = name?.takeIf { it.isNotBlank() } ?: PhoneNumbers.formatForDisplay(text.number)
        return NotifyDecision.Show(TextContent(text.id, text.number, who, oneLine(text.text)))
    }

    /** What the server's answer to a Confirm from the notification means. */
    fun confirmed(result: HubResult<Meeting>): HoldOutcome = when (result) {
        is HubResult.Ok -> if (result.value.status == MeetingStatus.CONFIRMED) HoldOutcome.Confirmed else HoldOutcome.AlreadyDecided(null)
        is HubResult.Failed -> when (val error = result.error) {
            HubError.SessionRevoked -> HoldOutcome.SignedOut
            is HubError.Refused -> when (error.code) {
                "already_decided", "no_booking" -> HoldOutcome.AlreadyDecided(error.message.takeIf { it.isNotBlank() })
                else -> HoldOutcome.Failed(MeetingText.refusal(error), offline = false)
            }
            HubError.NoNetwork -> HoldOutcome.Failed(null, offline = true)
            else -> HoldOutcome.Failed(MeetingText.refusal(error), offline = false)
        }
    }

    /**
     * Whether a confirm or decline made in the app ends the hold's notification: when the server took it, or said it
     * was already decided or gone. A request that did not reach the server leaves the notification (and its buttons).
     */
    fun settlesHold(result: HubResult<Meeting>): Boolean = when (result) {
        is HubResult.Ok -> true
        is HubResult.Failed -> (result.error as? HubError.Refused)?.code in SETTLED_CODES
    }

    private val SETTLED_CODES = setOf("already_decided", "no_booking", "hold_not_deleted")

    /** Whether a hold notification keeps its Confirm and Decline buttons after [outcome]. */
    fun keepsActions(outcome: HoldOutcome): Boolean = outcome is HoldOutcome.Failed

    /** One line of plain text: whitespace folded, cut at a word near [SUMMARY_CHARS]. Null when nothing is left. */
    fun oneLine(text: String?): String? = VoicemailText.preview(text, SUMMARY_CHARS)
}
