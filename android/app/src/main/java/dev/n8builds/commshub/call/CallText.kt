package dev.n8builds.commshub.call

import androidx.annotation.StringRes
import dev.n8builds.commshub.R
import dev.n8builds.commshub.phone.PhoneNumbers
import java.util.Locale

/** The words the call screens and notifications show for a call. */
object CallText {

    /**
     * The caller's name when Telnyx has one that is more than the number itself,
     * otherwise the formatted number, or null when neither is known.
     */
    fun displayName(call: CallSession): String? {
        val number = call.remoteNumber?.let(PhoneNumbers::formatForDisplay)
        val name = call.remoteName?.trim()?.takeIf { it.isNotEmpty() && !looksLikeNumber(it, call.remoteNumber) }
        return name ?: number
    }

    /** The number under the name, when the name is shown. */
    fun secondaryLine(call: CallSession): String? {
        val name = displayName(call) ?: return null
        val number = call.remoteNumber?.let(PhoneNumbers::formatForDisplay) ?: return null
        return number.takeIf { it != name }
    }

    @StringRes
    fun statusRes(call: CallSession): Int = when (val phase = call.phase) {
        CallPhase.Ringing -> R.string.call_status_incoming
        CallPhase.Dialing -> R.string.call_status_calling
        CallPhase.RemoteRinging -> R.string.call_status_ringing
        CallPhase.Connecting -> R.string.call_status_connecting
        CallPhase.Active -> R.string.call_status_active
        CallPhase.Reconnecting -> R.string.call_status_reconnecting
        is CallPhase.Ended -> endReasonRes(phase.reason)
    }

    @StringRes
    fun endReasonRes(reason: EndReason): Int = when (reason) {
        EndReason.HUNG_UP_HERE, EndReason.HUNG_UP_REMOTE -> R.string.call_status_ended
        EndReason.DECLINED -> R.string.call_status_declined
        EndReason.MISSED -> R.string.call_status_missed
        EndReason.ANSWERED_ELSEWHERE -> R.string.call_status_answered_elsewhere
        EndReason.BUSY -> R.string.call_status_busy
        EndReason.FAILED -> R.string.call_status_failed
    }

    /** "02:15", or "1:02:15" past an hour. */
    fun formatDuration(seconds: Long): String {
        val h = seconds / 3600
        val m = (seconds % 3600) / 60
        val s = seconds % 60
        return if (h > 0) {
            String.format(Locale.US, "%d:%02d:%02d", h, m, s)
        } else {
            String.format(Locale.US, "%02d:%02d", m, s)
        }
    }

    private fun looksLikeNumber(name: String, number: String?): Boolean {
        val nameE164 = PhoneNumbers.toE164(name) ?: return false
        return number == null || nameE164 == PhoneNumbers.toE164(number)
    }
}
