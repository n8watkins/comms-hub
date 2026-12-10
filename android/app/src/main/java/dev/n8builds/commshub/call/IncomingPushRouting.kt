package dev.n8builds.commshub.call

import dev.n8builds.commshub.telnyx.RegistrationStatus

/** How a call push relates to the call the app already has. */
enum class PushMatch {
    /** No call, or only one that has ended: ring for this one. */
    NEW_CALL,

    /** The call that is already ringing or in progress, announced a second time: ring once. */
    SAME_CALL,

    /** A different call while this phone is busy: turn it away. */
    OTHER_CALL,
}

/** What to do with the socket when a push announces a new call. */
enum class PushConnect {
    /** Log in with the push metadata, so Telnyx re-sends the invite on the new socket. */
    CONNECT_WITH_METADATA,

    /**
     * The socket is already up, so Telnyx sends the invite on it: keep it, and log in again with
     * the metadata only if the invite does not come within [IncomingPushRouting.INVITE_GRACE_MILLIS].
     */
    WAIT_FOR_INVITE,
}

/**
 * The duplicate-call guard and the socket choice for a call push.
 *
 * With the background connection on, one call can reach the app twice: as an invite on the
 * live socket and as a push. Whichever comes first creates the call; the other must join it.
 */
object IncomingPushRouting {

    /** How long a push waits for the invite on a socket that was already up. */
    const val INVITE_GRACE_MILLIS = 4_000L

    /**
     * Matches a push to the current call.
     *
     * The ids are compared first. Telnyx does not document that the push `call_id` equals the
     * socket invite's call id, so an incoming call that came by socket and has no push yet is also
     * the same call when the caller's number matches.
     */
    fun match(current: CallSession?, pushCallId: String, pushCallerE164: String?): PushMatch {
        if (current == null) return PushMatch.NEW_CALL
        val sameId = pushCallId.equals(current.telnyxCallId, ignoreCase = true) ||
            pushCallId.equals(current.pushCallId, ignoreCase = true)
        if (sameId) return PushMatch.SAME_CALL
        if (current.isEnded) return PushMatch.NEW_CALL
        val sameCaller = current.isIncoming && current.pushCallId == null &&
            pushCallerE164 != null && pushCallerE164 == current.remoteNumber
        return if (sameCaller) PushMatch.SAME_CALL else PushMatch.OTHER_CALL
    }

    fun connectFor(status: RegistrationStatus): PushConnect =
        if (status == RegistrationStatus.Connected) PushConnect.WAIT_FOR_INVITE else PushConnect.CONNECT_WITH_METADATA
}
