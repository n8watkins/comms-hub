package dev.n8builds.commshub.call

/**
 * The state of the one call the app handles at a time, as plain data.
 *
 * Everything that happens to a call (a push, a socket invite, a tap on Answer,
 * media connecting, a hang-up from either side) becomes a [CallEvent], and
 * [CallReducer.reduce] turns the old state and the event into the new state.
 * The reducer has no Android or Telnyx types, so every transition is unit tested.
 */
data class CallSession(
    /** Our own id for the call, stable from the first event to the end. */
    val localId: String,
    val direction: CallDirection,
    /** The other party, in E.164 when it is a phone number. */
    val remoteNumber: String?,
    val remoteName: String?,
    val phase: CallPhase,
    /** The Telnyx call id; null while an incoming push call waits for its socket invite. */
    val telnyxCallId: String? = null,
    /** The `call_id` from the push that announced the call, used to match cleanup pushes. */
    val pushCallId: String? = null,
    /** The raw push metadata, kept so the call can be declined even before the invite arrives. */
    val pushMetadata: String? = null,
    val muted: Boolean = false,
    val currentEndpoint: AudioEndpoint? = null,
    val availableEndpoints: List<AudioEndpoint> = emptyList(),
    /** Wall-clock time the media connected, for the call timer. */
    val connectedAtMillis: Long? = null,
    val endedAtMillis: Long? = null,
    /** Wall-clock time an outgoing call was started, to ask the server how it ended. */
    val startedAtMillis: Long? = null,
    /** Why an outgoing call did not connect or dropped, once ended; null for a normal end. */
    val failure: CallFailure? = null,
    /**
     * The id of the business line the call is on: the line an incoming call rings on (from its SIP header, or the
     * server), or the line an outgoing call was placed from. Null while unknown, or with a single line.
     */
    val lineId: String? = null,
) {
    val isIncoming: Boolean get() = direction == CallDirection.INCOMING
    val isRinging: Boolean get() = phase == CallPhase.Ringing
    val isEnded: Boolean get() = phase is CallPhase.Ended
    val isWaitingForInvite: Boolean get() = isIncoming && telnyxCallId == null && !isEnded

    /** Seconds since the media connected, or null before that. */
    fun elapsedSeconds(nowMillis: Long): Long? {
        val start = connectedAtMillis ?: return null
        val end = endedAtMillis ?: nowMillis
        return ((end - start) / 1000).coerceAtLeast(0)
    }

    /** Never print push metadata: it carries routing data the logs do not need. */
    override fun toString(): String =
        "CallSession(localId=$localId, direction=$direction, phase=$phase, " +
            "telnyxCallId=$telnyxCallId, muted=$muted, failure=$failure)"
}

enum class CallDirection { INCOMING, OUTGOING }

sealed interface CallPhase {
    /** Incoming, waiting for the user to answer or decline. */
    data object Ringing : CallPhase

    /** Outgoing, the invite is on its way. */
    data object Dialing : CallPhase

    /** Outgoing, the other phone is ringing. */
    data object RemoteRinging : CallPhase

    /** Answered here, waiting for audio to connect. */
    data object Connecting : CallPhase

    data object Active : CallPhase

    /** The network changed during the call and Telnyx is restoring it. */
    data object Reconnecting : CallPhase

    data class Ended(val reason: EndReason) : CallPhase
}

enum class EndReason {
    /** This phone hung up. */
    HUNG_UP_HERE,

    /** The other side hung up after the call connected, or cancelled an outgoing call. */
    HUNG_UP_REMOTE,

    /** The user declined an incoming call. */
    DECLINED,

    /** An incoming call stopped ringing before it was answered here. */
    MISSED,

    /** Another device took the call. */
    ANSWERED_ELSEWHERE,

    /** The phone is already in another call (for example a cellular call). */
    BUSY,

    /** Telnyx or the network failed the call. */
    FAILED,
}

enum class AudioRoute { EARPIECE, SPEAKER, BLUETOOTH, WIRED_HEADSET, OTHER }

data class AudioEndpoint(val id: String, val name: String, val route: AudioRoute)

sealed interface CallEvent {
    /** A push announced an incoming call; the socket invite follows after reconnecting. */
    data class IncomingPush(
        val localId: String,
        val pushCallId: String,
        val pushMetadata: String,
        val callerName: String?,
        val callerNumber: String?,
    ) : CallEvent

    /** The socket delivered an invite, either for a push call or while the app was open. */
    data class IncomingInvite(
        val localId: String,
        val telnyxCallId: String,
        val callerName: String?,
        val callerNumber: String?,
        /** The line the invite's `X-Hub-Line` header names; null without the header (a single line). */
        val lineId: String? = null,
    ) : CallEvent

    /** The server said which line the ringing call is on (it came after the call started ringing). */
    data class LineKnown(val localId: String, val lineId: String) : CallEvent

    /**
     * A push announced the call that is already here (it came first by socket): keep the push
     * id and metadata, so cleanup pushes match and a decline can still go through push.
     */
    data class PushJoined(val pushCallId: String, val pushMetadata: String) : CallEvent

    data class OutgoingStarted(
        val localId: String,
        val telnyxCallId: String,
        val number: String,
        val nowMillis: Long = 0,
        /** The line the call was placed from (the `X-Hub-Line` header sent); null when none was named. */
        val lineId: String? = null,
    ) : CallEvent

    data object RemoteRinging : CallEvent

    data object AnswerRequested : CallEvent

    data class MediaActive(val nowMillis: Long) : CallEvent

    data object Reconnecting : CallEvent

    data class MuteChanged(val muted: Boolean) : CallEvent

    data class EndpointsChanged(
        val current: AudioEndpoint?,
        val available: List<AudioEndpoint>,
    ) : CallEvent

    /**
     * The call is over. [callId] is the Telnyx or push call id the event refers to;
     * null means "the current call".
     */
    data class Ended(
        val reason: EndReason,
        val nowMillis: Long,
        val callId: String? = null,
        /** Why an outgoing call failed, as far as the SIP answer tells. Ignored for incoming calls. */
        val failure: CallFailure? = null,
    ) : CallEvent

    /**
     * The server said how an outgoing call that did not connect ended (`GET /api/calling/outgoing`).
     * Replaces the first guess from the SIP answer.
     */
    data class FailureExplained(val localId: String, val failure: CallFailure) : CallEvent

    /** The "call ended" screen has been shown long enough; forget the call. */
    data object Cleared : CallEvent
}

object CallReducer {

    fun reduce(state: CallSession?, event: CallEvent): CallSession? = when (event) {
        is CallEvent.IncomingPush -> state ?: CallSession(
            localId = event.localId,
            direction = CallDirection.INCOMING,
            remoteNumber = event.callerNumber,
            remoteName = event.callerName,
            phase = CallPhase.Ringing,
            pushCallId = event.pushCallId,
            pushMetadata = event.pushMetadata,
        )

        is CallEvent.IncomingInvite -> when {
            state == null -> CallSession(
                localId = event.localId,
                direction = CallDirection.INCOMING,
                remoteNumber = event.callerNumber,
                remoteName = event.callerName,
                phase = CallPhase.Ringing,
                telnyxCallId = event.telnyxCallId,
                lineId = event.lineId,
            )
            state.isWaitingForInvite -> state.copy(
                telnyxCallId = event.telnyxCallId,
                remoteNumber = state.remoteNumber ?: event.callerNumber,
                remoteName = state.remoteName ?: event.callerName,
                lineId = event.lineId ?: state.lineId,
            )
            else -> state
        }

        // Only the call it was asked about, only while it rings, and a line already known (the invite's header) wins.
        is CallEvent.LineKnown -> state?.takeIf { it.localId == event.localId && it.isIncoming && !it.isEnded && it.lineId == null }
            ?.copy(lineId = event.lineId) ?: state

        is CallEvent.PushJoined -> state?.takeIf { it.isIncoming && !it.isEnded }?.copy(
            pushCallId = state.pushCallId ?: event.pushCallId,
            pushMetadata = state.pushMetadata ?: event.pushMetadata,
        ) ?: state

        is CallEvent.OutgoingStarted -> state ?: CallSession(
            localId = event.localId,
            direction = CallDirection.OUTGOING,
            remoteNumber = event.number,
            remoteName = null,
            phase = CallPhase.Dialing,
            telnyxCallId = event.telnyxCallId,
            startedAtMillis = event.nowMillis,
            lineId = event.lineId,
        )

        CallEvent.RemoteRinging -> state?.takeIf { it.phase == CallPhase.Dialing }
            ?.copy(phase = CallPhase.RemoteRinging) ?: state

        CallEvent.AnswerRequested -> state?.takeIf { it.isIncoming && it.isRinging }
            ?.copy(phase = CallPhase.Connecting) ?: state

        is CallEvent.MediaActive -> state?.takeIf { !it.isEnded && it.phase != CallPhase.Active }
            ?.copy(
                phase = CallPhase.Active,
                connectedAtMillis = state.connectedAtMillis ?: event.nowMillis,
            ) ?: state

        CallEvent.Reconnecting -> state?.takeIf { it.phase == CallPhase.Active }
            ?.copy(phase = CallPhase.Reconnecting) ?: state

        is CallEvent.MuteChanged -> state?.takeIf { !it.isEnded }
            ?.copy(muted = event.muted) ?: state

        is CallEvent.EndpointsChanged -> state?.takeIf { !it.isEnded }
            ?.copy(currentEndpoint = event.current, availableEndpoints = event.available) ?: state

        is CallEvent.Ended -> state?.takeIf { !it.isEnded && it.matches(event.callId) }
            ?.copy(
                phase = CallPhase.Ended(endReasonFor(state, event.reason)),
                endedAtMillis = event.nowMillis,
                failure = if (state.isIncoming || event.reason == EndReason.HUNG_UP_HERE) null else event.failure,
            ) ?: state

        // Only for the same call, only an outgoing call that never connected: once a call was answered,
        // the server's outcome is "connected" and says nothing about how it ended.
        is CallEvent.FailureExplained -> state?.takeIf {
            it.localId == event.localId && it.isEnded && !it.isIncoming && it.connectedAtMillis == null &&
                (it.phase as CallPhase.Ended).reason != EndReason.HUNG_UP_HERE
        }?.copy(failure = event.failure) ?: state

        CallEvent.Cleared -> if (state?.isEnded == true) null else state
    }

    /**
     * An incoming call that ends before it was answered here is a missed call,
     * whoever ended it, unless the user declined it or another device took it.
     */
    private fun endReasonFor(state: CallSession, reason: EndReason): EndReason {
        val unanswered = state.isIncoming && state.connectedAtMillis == null &&
            (state.phase == CallPhase.Ringing)
        return if (unanswered && (reason == EndReason.HUNG_UP_REMOTE || reason == EndReason.FAILED)) {
            EndReason.MISSED
        } else {
            reason
        }
    }

    /**
     * Whether an event about [callId] concerns this call. While a push call waits
     * for its invite, the Telnyx id is unknown, so any id is accepted then.
     */
    private fun CallSession.matches(callId: String?): Boolean =
        callId == null || telnyxCallId == null ||
            callId.equals(telnyxCallId, ignoreCase = true) ||
            callId.equals(pushCallId, ignoreCase = true)
}
