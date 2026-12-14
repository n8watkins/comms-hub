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
        is CallPhase.Ended -> call.failure?.let(::failureRes) ?: endReasonRes(phase.reason)
    }

    /** A short title for why an outgoing call did not go through ("Busy", "No answer"). */
    @StringRes
    fun failureRes(failure: CallFailure): Int = when (failure) {
        CallFailure.NO_ANSWER -> R.string.call_failure_no_answer
        CallFailure.BUSY -> R.string.call_failure_busy
        CallFailure.DECLINED -> R.string.call_failure_declined
        CallFailure.INVALID_NUMBER -> R.string.call_failure_invalid_number
        CallFailure.NOT_ALLOWED -> R.string.call_failure_not_allowed
        CallFailure.NO_FUNDS -> R.string.call_failure_no_funds
        CallFailure.REFUSED_EMERGENCY, CallFailure.REFUSED_INTERNATIONAL, CallFailure.REFUSED_OUTSIDE_US_CA,
        CallFailure.REFUSED_PREMIUM, CallFailure.REFUSED_SERVICE_CODE -> R.string.call_failure_refused
        CallFailure.UNKNOWN_LINE -> R.string.call_failure_unknown_line
        CallFailure.CONNECTION_LOST -> R.string.call_failure_connection_lost
        CallFailure.FAILED -> R.string.call_status_failed
    }

    /** One sentence under the title that says what it means or what to do; null when the title says it all. */
    @StringRes
    fun failureDetailRes(failure: CallFailure): Int? = when (failure) {
        CallFailure.NO_ANSWER -> null
        CallFailure.BUSY -> null
        CallFailure.DECLINED -> R.string.call_failure_declined_detail
        CallFailure.INVALID_NUMBER -> R.string.call_failure_invalid_number_detail
        CallFailure.NOT_ALLOWED -> R.string.call_failure_not_allowed_detail
        CallFailure.NO_FUNDS -> R.string.call_failure_no_funds_detail
        CallFailure.REFUSED_EMERGENCY -> R.string.dial_refused_emergency
        CallFailure.REFUSED_INTERNATIONAL -> R.string.dial_refused_international
        CallFailure.REFUSED_OUTSIDE_US_CA -> R.string.dial_refused_outside_us_ca
        CallFailure.REFUSED_PREMIUM -> R.string.dial_refused_premium
        CallFailure.REFUSED_SERVICE_CODE -> R.string.dial_refused_service_code
        CallFailure.UNKNOWN_LINE -> R.string.call_failure_unknown_line_detail
        CallFailure.CONNECTION_LOST -> R.string.call_failure_connection_lost_detail
        CallFailure.FAILED -> R.string.call_failure_failed_detail
    }

    /** Why the app did not start a call, as one sentence for a snackbar. */
    @StringRes
    fun dialProblemRes(problem: DialProblem): Int = when (problem) {
        DialProblem.INVALID -> R.string.dial_refused_invalid
        DialProblem.STAR_CODE -> R.string.dial_refused_star_code
        DialProblem.SERVICE_CODE -> R.string.dial_refused_service_code
        DialProblem.INTERNATIONAL -> R.string.dial_refused_international
        DialProblem.OUTSIDE_US_CA -> R.string.dial_refused_outside_us_ca
        DialProblem.PREMIUM -> R.string.dial_refused_premium
        DialProblem.NO_NETWORK -> R.string.dial_problem_no_network
        DialProblem.NOT_CONNECTED -> R.string.dial_problem_not_connected
        DialProblem.IN_CALL -> R.string.dial_problem_in_call
        DialProblem.NO_BUSINESS_NUMBER -> R.string.dial_problem_no_business_number
        DialProblem.NO_MICROPHONE -> R.string.dial_problem_no_microphone
        DialProblem.COULD_NOT_START -> R.string.dial_problem_could_not_start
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
