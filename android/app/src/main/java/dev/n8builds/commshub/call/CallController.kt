package dev.n8builds.commshub.call

import android.content.Context
import android.net.Uri
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallControlScope
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import com.telnyx.webrtc.sdk.model.CallState
import dev.n8builds.commshub.data.SessionStore
import dev.n8builds.commshub.hub.LoginSource
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.push.PushMessage
import dev.n8builds.commshub.telnyx.RegistrationStatus
import dev.n8builds.commshub.telnyx.SessionEvent
import dev.n8builds.commshub.telnyx.TelnyxSession
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.launch
import java.util.UUID

/**
 * The one place that decides what happens to a call.
 *
 * It joins three systems that each see part of a call:
 * - Telnyx ([TelnyxSession]): signaling and audio.
 * - Android Telecom (Jetpack Core-Telecom [CallsManager]): the system's view of the
 *   call, so other calls, Bluetooth headsets, car kits and audio routing behave as
 *   for a normal phone call. On Android 14+ it uses the platform's transactional
 *   call API, on older versions a self-managed ConnectionService.
 * - The user (call screen and notification actions).
 *
 * Every change goes through [CallReducer], and [state] is the single source of truth
 * that the call screen, the notification and [CallService] render. All methods run on
 * the main thread.
 */
class CallController(
    private val context: Context,
    private val scope: CoroutineScope,
    private val session: TelnyxSession,
    private val callsManager: CallsManager,
    private val sessionStore: SessionStore,
    private val logins: LoginSource,
    private val notifications: CallNotifications,
    /** Reads whether the app is on screen, the lock screen and the permissions, for [IncomingSurfaces]. */
    private val surfaceConditions: AndroidSurfaceConditions,
    /**
     * True while the background connection service keeps the app running. A socket invite can
     * then ring with a plain full-screen notification when Android refuses a second foreground
     * service from the background.
     */
    private val backgroundConnectionRunning: () -> Boolean = { false },
    private val clock: () -> Long = System::currentTimeMillis,
    /**
     * How the server says an outgoing call to this number, started at or after this time, ended
     * (`GET /api/calling/outgoing`, an outcome such as `busy`), or null when it does not know (yet).
     */
    private val outgoingResults: suspend (number: String, sinceMillis: Long) -> String? = { _, _ -> null },
    /**
     * Gives back the audio mode and speakerphone the Telnyx SDK takes for an invite and leaves behind
     * after a call ([AppAudioMode]). Nothing in the app changes the audio mode before a call is answered.
     */
    private val releaseAppAudio: () -> Unit = {},
    /**
     * The line id to name in an outgoing call's `X-Hub-Line` header, given the line the caller asked for (a call back's
     * line) or null for the "From" picker's; null means no header (an account with one line). See [dev.n8builds.commshub.data.FromLine].
     */
    private val outgoingLine: (requested: String?) -> String? = { null },
    /**
     * The line of the call ringing now from this number (`GET /api/calls/ringing`), for a call that woke the app by
     * push before its socket invite (and its `X-Hub-Line` header) arrived. Null when the server does not say.
     */
    private val ringingLine: suspend (callerNumber: String?) -> String? = { null },
) {
    private val _state = MutableStateFlow<CallSession?>(null)
    val state: StateFlow<CallSession?> = _state.asStateFlow()

    private val surfaces = IncomingSurfaceTracker(surfaceConditions::read)

    /**
     * Where the ringing incoming call shows ([IncomingSurfaces]); null when no incoming call rings.
     * [CallService] renders the notification from it, and the call screen reports itself through
     * [onCallScreenVisible].
     */
    val incomingSurface: StateFlow<IncomingSurface?> = surfaces.surface

    /** Actions to run inside the Telecom call scope; null when no call is registered. */
    private var telecomActions: Channel<TelecomAction>? = null
    private var telecomJob: Job? = null
    private var endpoints: List<CallEndpointCompat> = emptyList()

    /** The user answered a push call before its socket invite arrived. */
    private var answerWhenInviteArrives = false
    private var clearJob: Job? = null
    private var explainJob: Job? = null

    /** Called after an ended call has been cleared from the screen. */
    var onCallCleared: () -> Unit = {}

    init {
        scope.launch { session.events.collect(::onSessionEvent) }
    }

    // region Starting calls

    /**
     * A push announced a call. Called by [CallService] after it went to the foreground.
     *
     * With the background connection on, the same call may already have arrived as a socket
     * invite: it then rings once ([IncomingPushRouting.match]).
     */
    fun onIncomingPush(push: PushMessage.IncomingCall) {
        val current = _state.value
        val callerNumber = push.callerNumber?.let { PhoneNumbers.toE164(it) ?: it }
        when (IncomingPushRouting.match(current, push.pushCallId, callerNumber)) {
            PushMatch.SAME_CALL -> {
                reduce(CallEvent.PushJoined(push.pushCallId, push.metadataJson))
                return
            }
            PushMatch.OTHER_CALL -> {
                declineBusyPush(push)
                return
            }
            PushMatch.NEW_CALL -> Unit
        }
        if (sessionStore.load() == null) {
            Log.w(TAG, "Call push received while signed out")
            return
        }
        clearJob?.cancel()
        answerWhenInviteArrives = false
        val localId = UUID.randomUUID().toString()
        val surface = surfaces.onRingingStarted(localId)
        // Replaces an ended call still on screen in one step, so the call service never sees
        // "no call" in between and stops itself while this one starts ringing.
        _state.value = CallReducer.reduce(
            null,
            CallEvent.IncomingPush(
                localId = localId,
                pushCallId = push.pushCallId,
                pushMetadata = push.metadataJson,
                callerName = push.callerName,
                callerNumber = callerNumber,
            ),
        )
        surfaces.onCall(_state.value)
        // The push does not say which line rings; the server does (with two or more lines).
        learnLine(localId, callerNumber)
        if (surface == IncomingSurface.NONE) {
            // Nothing could show it (the "Incoming calls" notifications are off and the app is not on
            // screen): turn it away so it reaches the receptionist instead of ringing with no Answer.
            Log.w(TAG, "No way to show the pushed call; declining it")
            decline()
            return
        }
        if (surface == IncomingSurface.CALL_SCREEN) openCallScreen()
        when (IncomingPushRouting.connectFor(session.status.value)) {
            PushConnect.CONNECT_WITH_METADATA -> session.connect(pushMetadata = push.metadataJson)
            PushConnect.WAIT_FOR_INVITE -> scope.launch {
                // The socket is up, so the invite should come on it. If it does not (the socket was
                // half dead, which may be why Telnyx pushed), log in again so Telnyx re-sends it.
                delay(IncomingPushRouting.INVITE_GRACE_MILLIS)
                val call = _state.value
                if (call != null && call.localId == localId && call.isWaitingForInvite) {
                    Log.i(TAG, "No invite on the open socket; logging in again for the pushed call")
                    session.disconnect()
                    session.connect(pushMetadata = push.metadataJson)
                }
            }
        }
        registerWithTelecom()
    }

    /** A cleanup push: the call stopped ringing (missed) or another device took it. */
    fun onCleanupPush(push: PushMessage) {
        val (reason, callId) = when (push) {
            is PushMessage.MissedCall -> EndReason.MISSED to push.pushCallId
            is PushMessage.AnsweredElsewhere -> EndReason.ANSWERED_ELSEWHERE to push.pushCallId
            else -> return
        }
        val current = _state.value
        if (current != null && current.isRinging) {
            reduce(CallEvent.Ended(reason, clock(), callId))
        } else if (current == null && push is PushMessage.MissedCall) {
            // The ringing call is not in memory (the process was restarted): still tell the user.
            notifications.cancel(CallNotifications.ID_INCOMING)
            notifications.showMissedCall(push.callerNumber, push.callerName)
        }
    }

    /** Asks the server which line the ringing call is on and puts it on the call; a failed answer leaves the call as it is. */
    private fun learnLine(localId: String, callerNumber: String?) {
        scope.launch {
            val lineId = ringingLine(callerNumber) ?: return@launch
            reduce(CallEvent.LineKnown(localId, lineId))
        }
    }

    sealed interface PlaceCallResult {
        data object Started : PlaceCallResult
        data class Refused(val problem: DialProblem) : PlaceCallResult

        /** An emergency number: hand it to the phone's own dialer ([DialPolicy]). */
        data class Emergency(val number: String) : PlaceCallResult
    }

    /**
     * Starts an outgoing call from the business number, after [DialPolicy] allowed the number.
     * The caller id is set by the server and Telnyx, not by this phone (worker/src/outbound.ts).
     */
    fun placeCall(input: String, lineId: String? = null): PlaceCallResult {
        val number = when (val decision = DialPolicy.check(input)) {
            is DialDecision.Place -> decision.e164
            is DialDecision.Emergency -> return PlaceCallResult.Emergency(decision.number)
            is DialDecision.Refused -> return PlaceCallResult.Refused(decision.reason)
        }
        if (_state.value?.isEnded == false) return PlaceCallResult.Refused(DialProblem.IN_CALL)
        val status = session.status.value
        if (status != RegistrationStatus.Connected) return PlaceCallResult.Refused(DialProblems.forStatus(status))
        if (session.callerIdNumber == null) return PlaceCallResult.Refused(DialProblem.NO_BUSINESS_NUMBER)
        clearJob?.cancel()
        explainJob?.cancel()
        _state.value = null
        surfaces.onCall(null)
        val header = outgoingLine(lineId)
        val telnyxId = try {
            session.placeCall(number, header)
        } catch (e: IllegalStateException) {
            Log.w(TAG, "Could not start the call", e)
            null
        } ?: return PlaceCallResult.Refused(DialProblem.COULD_NOT_START)
        reduce(CallEvent.OutgoingStarted(UUID.randomUUID().toString(), telnyxId.toString(), number, clock(), header))
        CallService.start(context)
        registerWithTelecom()
        return PlaceCallResult.Started
    }

    // endregion

    // region User actions

    fun answer() = answer(requestedBySystem = false)

    /**
     * [requestedBySystem] is true when Telecom itself asked (a headset button, a car kit,
     * a watch); Telecom has then already answered its side.
     */
    private fun answer(requestedBySystem: Boolean) {
        val call = _state.value ?: return
        if (!call.isIncoming || !call.isRinging) return
        reduce(CallEvent.AnswerRequested)
        // Usually already running; when a socket invite rang without it, answering is the
        // moment Android lets it start (the call screen is open).
        CallService.start(context)
        if (!requestedBySystem) telecomActions?.trySend(TelecomAction.Answer)
        val telnyxId = call.telnyxCallId
        if (telnyxId == null) {
            answerWhenInviteArrives = true
        } else {
            acceptTelnyx(telnyxId)
        }
    }

    fun decline() {
        val call = _state.value ?: return
        if (!call.isIncoming || !call.isRinging) return
        rejectTelnyx(call)
        reduce(CallEvent.Ended(EndReason.DECLINED, clock()))
    }

    fun hangUp() {
        val call = _state.value ?: return
        if (call.isEnded) return
        if (call.isIncoming && call.isRinging) {
            decline()
            return
        }
        call.telnyxCallId?.let { endTelnyx(it) }
        reduce(CallEvent.Ended(EndReason.HUNG_UP_HERE, clock()))
    }

    fun setMuted(muted: Boolean) {
        val call = _state.value ?: return
        if (call.isEnded) return
        call.telnyxCallId?.let { session.setMuted(UUID.fromString(it), muted) }
        reduce(CallEvent.MuteChanged(muted))
    }

    fun sendDtmf(digit: Char) {
        val call = _state.value ?: return
        if (call.phase != CallPhase.Active) return
        call.telnyxCallId?.let { session.sendDtmf(UUID.fromString(it), digit.toString()) }
    }

    /** Switches audio to the endpoint with this id (earpiece, speaker, a Bluetooth headset...). */
    fun selectEndpoint(id: String) {
        val endpoint = endpoints.firstOrNull { it.identifier.toString() == id } ?: return
        telecomActions?.trySend(TelecomAction.SwitchEndpoint(endpoint))
    }

    /** Speaker on, or back to the best private route (Bluetooth, wired headset, then earpiece). */
    fun toggleSpeaker() {
        val call = _state.value ?: return
        val target = if (call.currentEndpoint?.route == AudioRoute.SPEAKER) {
            call.availableEndpoints.firstOrNull { it.route == AudioRoute.BLUETOOTH }
                ?: call.availableEndpoints.firstOrNull { it.route == AudioRoute.WIRED_HEADSET }
                ?: call.availableEndpoints.firstOrNull { it.route == AudioRoute.EARPIECE }
        } else {
            call.availableEndpoints.firstOrNull { it.route == AudioRoute.SPEAKER }
        }
        target?.let { selectEndpoint(it.id) }
    }

    // endregion

    // region Telnyx

    /**
     * Debug builds only (`DebugIncomingCallReceiver` in `app/src/debug`): rings as if an invite had
     * come over the socket, with no Telnyx call behind it, so the incoming-call screens can be tried on
     * an emulator without the live server. Answering such a call cannot connect.
     */
    internal fun simulateSocketInvite(callerName: String?, callerNumber: String?) {
        onSessionEvent(SessionEvent.Invite(UUID.randomUUID(), callerName, callerNumber))
    }

    /**
     * Debug builds only, with [simulateSocketInvite]: answers the made-up call as if Telnyx had connected
     * it (Telecom answers and the call shows as connected), so the in-call keys can be tried on an emulator.
     * No audio flows, because no Telnyx call exists.
     */
    internal fun simulateAnswered() {
        val call = _state.value ?: return
        if (!call.isIncoming || !call.isRinging) return
        reduce(CallEvent.AnswerRequested)
        CallService.start(context)
        telecomActions?.trySend(TelecomAction.Answer)
        reduce(CallEvent.MediaActive(clock()))
    }

    private fun onSessionEvent(event: SessionEvent) {
        val call = _state.value
        when (event) {
            is SessionEvent.Invite -> onInvite(event, call)
            is SessionEvent.Bye -> {
                if (call != null && !call.isEnded) {
                    reduce(
                        CallEvent.Ended(
                            EndReason.HUNG_UP_REMOTE,
                            clock(),
                            event.callId.toString(),
                            failure = failureOnRemoteEnd(call, event.sipCode),
                        ),
                    )
                }
            }
            is SessionEvent.RemoteRinging -> {
                if (call != null && event.callId.toString().equals(call.telnyxCallId, ignoreCase = true)) {
                    reduce(CallEvent.RemoteRinging)
                }
            }
            is SessionEvent.CallStateChanged -> {
                if (call == null || call.isEnded) return
                if (!event.callId.toString().equals(call.telnyxCallId, ignoreCase = true)) return
                onTelnyxCallState(event.state)
            }
        }
    }

    private fun onInvite(event: SessionEvent.Invite, call: CallSession?) {
        val callId = event.callId.toString()
        // The SDK has just set MODE_RINGTONE and turned the speakerphone on for this invite
        // (TelnyxClient.playRingtone runs even without a ringtone). When this invite is the call that
        // rings, give both back: before an answer the app's own ringer needs neither.
        if (call == null || call.isEnded || call.isWaitingForInvite) releaseAppAudio()
        when {
            call == null || call.isEnded -> {
                // The app is open and connected, so the invite came straight over the socket.
                clearJob?.cancel()
                _state.value = null
                surfaces.onCall(null)
                answerWhenInviteArrives = false
                val localId = UUID.randomUUID().toString()
                // Chosen before the call is in the state, so the call service's first notification
                // already has the right form.
                val surface = surfaces.onRingingStarted(localId)
                reduce(
                    CallEvent.IncomingInvite(
                        localId = localId,
                        telnyxCallId = callId,
                        callerName = event.callerName,
                        callerNumber = event.callerNumber?.let { PhoneNumbers.toE164(it) ?: it },
                        lineId = event.lineId,
                    ),
                )
                if (event.lineId == null) learnLine(localId, event.callerNumber?.let { PhoneNumbers.toE164(it) ?: it })
                if (surface == IncomingSurface.NONE || !CallService.start(context) && !ringsWithoutService(surface)) {
                    // Nothing can show the call, or Android did not let the app ring from the background:
                    // reject so the call falls back to the receptionist at once instead of ringing nowhere.
                    endTelnyx(callId)
                    reduce(CallEvent.Ended(EndReason.FAILED, clock(), callId))
                    return
                }
                registerWithTelecom()
                // Only while the app is on screen: elsewhere the notification is the one surface
                // (a banner while the phone is in use, the full-screen intent while it is locked).
                if (surface == IncomingSurface.CALL_SCREEN) openCallScreen()
            }
            call.isWaitingForInvite -> {
                reduce(
                    CallEvent.IncomingInvite(
                        localId = call.localId,
                        telnyxCallId = callId,
                        callerName = event.callerName,
                        callerNumber = event.callerNumber,
                        lineId = event.lineId,
                    ),
                )
                if (answerWhenInviteArrives) {
                    answerWhenInviteArrives = false
                    acceptTelnyx(callId)
                }
            }
            callId.equals(call.telnyxCallId, ignoreCase = true) -> Unit
            else -> {
                // Already in a call: turn the second one away so it goes to the receptionist. The SDK's
                // MODE_RINGTONE is replaced by MODE_IN_COMMUNICATION again when it ends the invite; put
                // the call's audio route back (it switched the speakerphone on for the invite).
                endTelnyx(callId)
                call.currentEndpoint?.let { selectEndpoint(it.id) }
            }
        }
    }

    /**
     * The call service could not start for a socket invite. With the background connection keeping the
     * app alive, ring with the same notification the call service would show; answering opens the call
     * screen, and from there the call service can start. With the call screen as the surface (the app is
     * on screen) the screen alone is enough. Returns false when the call cannot ring.
     */
    private fun ringsWithoutService(surface: IncomingSurface): Boolean {
        if (surface == IncomingSurface.CALL_SCREEN) return true
        val ringing = _state.value ?: return false
        if (!backgroundConnectionRunning() || !notifications.canNotify()) return false
        Log.i(TAG, "Ringing a socket invite without the call service")
        notifications.update(CallNotifications.ID_INCOMING, notifications.incoming(ringing, surface))
        return true
    }

    private fun openCallScreen() {
        if (!surfaceConditions.openCallScreen()) surfaces.onCallScreenNotOpened()
    }

    /** The call screen started (true) or stopped (false); see [IncomingSurfaceTracker.onCallScreenVisible]. */
    fun onCallScreenVisible(visible: Boolean) = surfaces.onCallScreenVisible(visible)

    private fun onTelnyxCallState(state: CallState) {
        when (state) {
            CallState.ACTIVE -> {
                val outgoing = _state.value?.isIncoming == false
                reduce(CallEvent.MediaActive(clock()))
                // An answered incoming call is already active in Telecom; an outgoing one becomes active now.
                if (outgoing) telecomActions?.trySend(TelecomAction.SetActive)
            }
            is CallState.RECONNECTING, is CallState.DROPPED -> reduce(CallEvent.Reconnecting)
            is CallState.DONE -> _state.value?.let { call ->
                reduce(CallEvent.Ended(EndReason.HUNG_UP_REMOTE, clock(), failure = failureOnRemoteEnd(call, state.reason?.sipCode)))
            }
            CallState.ERROR -> _state.value?.let { call ->
                val failure = if (call.connectedAtMillis != null) CallFailure.CONNECTION_LOST else CallFailure.FAILED
                reduce(CallEvent.Ended(EndReason.FAILED, clock(), failure = failure))
            }
            // RINGING is set by the SDK as soon as an outgoing invite is created, so it only
            // means "calling"; the far end ringing arrives as SessionEvent.RemoteRinging.
            CallState.NEW, CallState.CONNECTING, CallState.RINGING, CallState.RENEGOTIATING, CallState.HELD -> Unit
        }
    }

    private fun acceptTelnyx(callId: String) {
        try {
            session.accept(UUID.fromString(callId))
        } catch (e: IllegalStateException) {
            Log.w(TAG, "Could not answer", e)
            reduce(CallEvent.Ended(EndReason.FAILED, clock()))
        }
    }

    private fun endTelnyx(callId: String) {
        try {
            session.endCall(UUID.fromString(callId))
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "Bad call id", e)
        }
    }

    private fun rejectTelnyx(call: CallSession) {
        val telnyxId = call.telnyxCallId
        val metadata = call.pushMetadata
        when {
            telnyxId != null -> endTelnyx(telnyxId)
            metadata != null && sessionStore.load() != null -> scope.launch {
                session.declineViaPush(metadata)
            }
        }
    }

    private fun declineBusyPush(push: PushMessage.IncomingCall) {
        if (sessionStore.load() == null) return
        scope.launch {
            TelnyxSession.declineWithDedicatedClient(
                context = context,
                logins = logins,
                pushMetadata = push.metadataJson,
                fcmToken = sessionStore.fcmToken,
            )
        }
    }

    // endregion

    // region Telecom

    private sealed interface TelecomAction {
        data object Answer : TelecomAction
        data object SetActive : TelecomAction
        data class Disconnect(val cause: DisconnectCause) : TelecomAction
        data class SwitchEndpoint(val endpoint: CallEndpointCompat) : TelecomAction
    }

    private fun registerWithTelecom() {
        val call = _state.value ?: return
        val actions = Channel<TelecomAction>(Channel.UNLIMITED)
        telecomActions = actions
        val number = call.remoteNumber ?: "anonymous"
        val attributes = CallAttributesCompat(
            displayName = CallText.displayName(call) ?: number,
            address = Uri.fromParts("tel", number, null),
            direction = if (call.isIncoming) {
                CallAttributesCompat.DIRECTION_INCOMING
            } else {
                CallAttributesCompat.DIRECTION_OUTGOING
            },
            callType = CallAttributesCompat.CALL_TYPE_AUDIO_CALL,
            // No hold support in version 1: another call ends this one instead of parking it.
            callCapabilities = 0,
        )
        telecomJob?.cancel()
        telecomJob = scope.launch {
            try {
                callsManager.addCall(
                    attributes,
                    onAnswer = { answer(requestedBySystem = true) },
                    onDisconnect = { onSystemDisconnect() },
                    onSetActive = {},
                    onSetInactive = {},
                ) {
                    launch { runActions(actions) }
                    launch {
                        availableEndpoints.collect { list ->
                            endpoints = list
                            reduceEndpoints(current = null, available = list, keepCurrent = true)
                        }
                    }
                    launch {
                        currentCallEndpoint.collect { endpoint ->
                            reduceEndpoints(current = endpoint, available = endpoints, keepCurrent = false)
                        }
                    }
                    launch {
                        isMuted.collect { muted ->
                            val call = _state.value ?: return@collect
                            // Mute changed outside the app (a headset button, the system UI).
                            if (call.muted != muted) setMuted(muted)
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The platform refused the call, most often because another call is active.
                Log.w(TAG, "Telecom did not accept the call", e)
                val current = _state.value
                if (current != null && !current.isEnded) {
                    if (current.isIncoming) rejectTelnyx(current) else current.telnyxCallId?.let(::endTelnyx)
                    reduce(CallEvent.Ended(EndReason.BUSY, clock()))
                }
            } finally {
                if (telecomActions === actions) telecomActions = null
            }
        }
    }

    private suspend fun CallControlScope.runActions(actions: Channel<TelecomAction>) {
        actions.consumeAsFlow().collect { action ->
            val result = when (action) {
                TelecomAction.Answer -> answer(CallAttributesCompat.CALL_TYPE_AUDIO_CALL)
                TelecomAction.SetActive -> setActive()
                is TelecomAction.SwitchEndpoint -> requestEndpointChange(action.endpoint)
                is TelecomAction.Disconnect -> disconnect(action.cause)
            }
            if (result is CallControlResult.Error) {
                Log.w(TAG, "Telecom action $action failed with code ${result.errorCode}")
            }
        }
    }

    /** The system ended the call (a headset button, a car kit, another call taking over). */
    private fun onSystemDisconnect() {
        val call = _state.value ?: return
        if (call.isEnded) return
        if (call.isIncoming && call.isRinging) decline() else hangUp()
    }

    private fun reduceEndpoints(current: CallEndpointCompat?, available: List<CallEndpointCompat>, keepCurrent: Boolean) {
        val mappedAvailable = available.map { it.toAudioEndpoint() }
        val mappedCurrent = if (keepCurrent) _state.value?.currentEndpoint else current?.toAudioEndpoint()
        reduce(CallEvent.EndpointsChanged(mappedCurrent, mappedAvailable))
    }

    private fun CallEndpointCompat.toAudioEndpoint() = AudioEndpoint(
        id = identifier.toString(),
        name = name.toString(),
        route = when (type) {
            CallEndpointCompat.TYPE_EARPIECE -> AudioRoute.EARPIECE
            CallEndpointCompat.TYPE_SPEAKER -> AudioRoute.SPEAKER
            CallEndpointCompat.TYPE_BLUETOOTH -> AudioRoute.BLUETOOTH
            CallEndpointCompat.TYPE_WIRED_HEADSET -> AudioRoute.WIRED_HEADSET
            else -> AudioRoute.OTHER
        },
    )

    // endregion

    private fun reduce(event: CallEvent) {
        val before = _state.value
        val after = CallReducer.reduce(before, event)
        if (after == before) return
        _state.value = after
        surfaces.onCall(after)
        if (after != null && after.isEnded && before?.isEnded != true) onEnded(after)
    }

    /** The first guess at why an outgoing call ended, from the SIP answer; null for an incoming call. */
    private fun failureOnRemoteEnd(call: CallSession, sipCode: Int?): CallFailure? {
        if (call.isIncoming) return null
        return if (call.connectedAtMillis == null) CallFailures.fromSip(sipCode) else null
    }

    /**
     * Asks the server how an outgoing call that did not connect ended, a few times while the "ended"
     * screen shows, and puts the answer on screen ("Busy", "Out of funds").
     */
    private fun explainFailure(call: CallSession) {
        val number = call.remoteNumber ?: return
        val since = (call.startedAtMillis ?: clock()) - LOOKUP_MARGIN_MS
        explainJob?.cancel()
        explainJob = scope.launch {
            for (wait in EXPLAIN_WAITS_MS) {
                delay(wait)
                val outcome = try {
                    outgoingResults(number, since)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.w(TAG, "Could not ask how the call ended", e)
                    null
                }
                if (CallFailures.isFinal(outcome)) {
                    CallFailures.fromServer(outcome)?.let { reduce(CallEvent.FailureExplained(call.localId, it)) }
                    return@launch
                }
            }
        }
    }

    private fun onEnded(call: CallSession) {
        answerWhenInviteArrives = false
        // The SDK leaves MODE_IN_COMMUNICATION set after every hang-up or decline; while the app stays
        // running, the phone would otherwise count as in a call (notification sounds become a short beep).
        releaseAppAudio()
        // Stops a ringing notification that was shown without the call service.
        notifications.cancel(CallNotifications.ID_INCOMING)
        val reason = (call.phase as CallPhase.Ended).reason
        telecomActions?.trySend(TelecomAction.Disconnect(disconnectCauseFor(reason)))
        if (reason == EndReason.MISSED) notifications.showMissedCall(call.remoteNumber, call.remoteName)
        val notConnected = !call.isIncoming && call.connectedAtMillis == null && reason != EndReason.HUNG_UP_HERE
        if (notConnected) explainFailure(call)
        clearJob?.cancel()
        clearJob = scope.launch {
            // A call that did not go through stays on screen long enough to read why.
            delay(if (notConnected || call.failure != null) FAILED_SCREEN_MS else ENDED_SCREEN_MS)
            reduce(CallEvent.Cleared)
            // Again, for SDK calls that came after the end (a late bye or call state).
            if (_state.value == null) releaseAppAudio()
            telecomJob?.cancel()
            telecomJob = null
            onCallCleared()
        }
    }

    private fun disconnectCauseFor(reason: EndReason) = DisconnectCause(
        when (reason) {
            EndReason.HUNG_UP_HERE -> DisconnectCause.LOCAL
            EndReason.HUNG_UP_REMOTE -> DisconnectCause.REMOTE
            EndReason.DECLINED -> DisconnectCause.REJECTED
            EndReason.MISSED -> DisconnectCause.MISSED
            EndReason.ANSWERED_ELSEWHERE -> DisconnectCause.ANSWERED_ELSEWHERE
            EndReason.BUSY -> DisconnectCause.BUSY
            EndReason.FAILED -> DisconnectCause.ERROR
        },
    )

    private companion object {
        const val TAG = "CallController"

        /** How long the call screen shows "Call ended" before closing. */
        const val ENDED_SCREEN_MS = 1_500L

        /** How long it shows why an outgoing call did not go through. */
        const val FAILED_SCREEN_MS = 4_500L

        /** When to ask the server how an outgoing call ended, after it ended (the waits add up). */
        val EXPLAIN_WAITS_MS = listOf(300L, 700L, 1_200L)

        /** Allowance for the phone's clock being ahead of the server's. */
        const val LOOKUP_MARGIN_MS = 60_000L
    }
}
