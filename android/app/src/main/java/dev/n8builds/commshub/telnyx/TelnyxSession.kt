package dev.n8builds.commshub.telnyx

import android.content.Context
import android.util.Log
import com.telnyx.webrtc.sdk.Call
import com.telnyx.webrtc.sdk.TelnyxClient
import com.telnyx.webrtc.sdk.TokenConfig
import com.telnyx.webrtc.sdk.model.CallState
import com.telnyx.webrtc.sdk.model.ConnectionStatus
import com.telnyx.webrtc.sdk.model.LogLevel
import com.telnyx.webrtc.sdk.model.SocketMethod
import com.telnyx.webrtc.sdk.model.SocketStatus
import com.telnyx.webrtc.sdk.verto.receive.ByeResponse
import com.telnyx.webrtc.sdk.verto.receive.InviteResponse
import com.telnyx.webrtc.sdk.verto.receive.LoginResponse
import com.telnyx.webrtc.sdk.verto.receive.RingingResponse
import dev.n8builds.commshub.connection.TokenRefresh
import dev.n8builds.commshub.data.FromLine
import dev.n8builds.commshub.hub.LoginResult
import dev.n8builds.commshub.hub.LoginSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/** Something the Telnyx socket told the app about a call. */
sealed interface SessionEvent {
    data class Invite(val callId: UUID, val callerName: String?, val callerNumber: String?, val lineId: String? = null) : SessionEvent
    data class Bye(val callId: UUID, val sipCode: Int?) : SessionEvent

    /** The far end of an outgoing call is ringing (`telnyx_rtc.ringing`). */
    data class RemoteRinging(val callId: UUID) : SessionEvent
    data class CallStateChanged(val callId: UUID, val state: CallState) : SessionEvent
}

/** Supplies the Firebase Cloud Messaging token that lets Telnyx wake this phone. */
fun interface PushTokenProvider {
    /** The current token, or null when push is not available in this build. */
    suspend fun currentToken(): String?
}

/**
 * The app's single connection to Telnyx.
 *
 * It wraps one [TelnyxClient] for the whole process, turns the SDK's flows into a
 * [RegistrationStatus] for the status line and [SessionEvent]s for the call controller,
 * and owns the decline-from-push path. Every method is called on the main thread.
 *
 * It logs in with a short-lived Telnyx login token from the Comms Hub server ([LoginSource]),
 * never with a SIP password. Before each login it asks for a token, so a login woken by a
 * push works without anyone at the phone; while the socket stays up it logs in again with a
 * new token shortly before the old one expires.
 */
class TelnyxSession(
    private val context: Context,
    private val scope: CoroutineScope,
    private val pushTokens: PushTokenProvider,
    private val logins: LoginSource,
    /** The business number outgoing calls show, as the server last reported it. */
    private val callerId: () -> String?,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val client: TelnyxClient by lazy { TelnyxClient(context.applicationContext).also(::observe) }

    private val _status = MutableStateFlow<RegistrationStatus>(RegistrationStatus.Idle)
    val status: StateFlow<RegistrationStatus> = _status.asStateFlow()

    private val _events = MutableSharedFlow<SessionEvent>(extraBufferCapacity = 64)
    val events: SharedFlow<SessionEvent> = _events.asSharedFlow()

    /** True once [connect] ran, until sign-out: the client exists and may hold a socket. */
    private var started = false
    private var intentionallyDisconnected = true
    private var lastError: RegistrationStatus.Offline? = null
    private var connectJob: Job? = null
    private var refreshJob: Job? = null

    /** Whether the current login already used a token fetched fresh after a refusal. */
    private var usedFreshToken = false
    private var lastPushMetadata: String? = null
    private val callStateJobs = mutableMapOf<UUID, Job>()

    /** True while the socket is up or on its way up, so a second connect must not replace it. */
    val isConnectedOrConnecting: Boolean
        get() = _status.value == RegistrationStatus.Connected || _status.value == RegistrationStatus.Connecting

    /** The number outgoing calls show, from the server; null when the server has none. */
    val callerIdNumber: String? get() = callerId()

    /**
     * Connects and registers. [pushMetadata] is the raw `metadata` of a call push:
     * with it, Telnyx re-sends that call's invite as soon as the login completes.
     * [freshToken] asks the server for a new login token instead of the cached one.
     */
    fun connect(pushMetadata: String? = null, freshToken: Boolean = false) {
        started = true
        intentionallyDisconnected = false
        lastError = null
        usedFreshToken = freshToken
        lastPushMetadata = pushMetadata
        _status.value = RegistrationStatus.Connecting
        connectJob?.cancel()
        refreshJob?.cancel()
        connectJob = scope.launch {
            val login = logins.login(fresh = freshToken)
            if (intentionallyDisconnected) return@launch
            val ready = when (login) {
                is LoginResult.Ready -> login
                LoginResult.SignedOut -> {
                    _status.value = RegistrationStatus.Idle
                    return@launch
                }
                is LoginResult.Failed -> {
                    val offline = LoginErrors.offlineFor(login.error)
                    lastError = offline
                    _status.value = offline
                    return@launch
                }
            }
            val fcmToken = pushTokens.currentToken()
            if (intentionallyDisconnected) return@launch
            client.connect(
                tokenConfig = tokenConfig(ready, fcmToken),
                txPushMetaData = pushMetadata,
                autoLogin = true,
            )
            scheduleRefresh(ready.token.expiresAtMillis)
        }
    }

    /** Disconnects on purpose (signed out, or nothing needs the socket: see ConnectionPolicy). */
    fun disconnect() {
        intentionallyDisconnected = true
        connectJob?.cancel()
        refreshJob?.cancel()
        _status.value = RegistrationStatus.Idle
        if (started) client.disconnect()
    }

    /** Called when the network comes back: reconnect if we were meant to be online. */
    fun onNetworkAvailable() {
        if (!started || intentionallyDisconnected || isConnectedOrConnecting) return
        connect()
    }

    fun onNetworkLost() {
        if (intentionallyDisconnected) return
        if (_status.value != RegistrationStatus.Connected) {
            _status.value = TelnyxErrors.offlineFor(TelnyxErrors.NETWORK_OFFLINE)
        }
    }

    /**
     * Starts an outgoing call. Null when the server has no business number. The caller id sent here is
     * only a hint: the Worker dials the number from its own BUSINESS_NUMBER, and the Telnyx connection
     * overrides the caller id of every outbound call (worker/src/outbound.ts), so this phone cannot choose it.
     *
     * [lineId] names the business line to call from: it travels as the call's `X-Hub-Line` SIP header, which the
     * Worker reads to pick the line and its caller id. Null sends no header (the Worker then uses the line last called).
     */
    fun placeCall(destinationE164: String, lineId: String? = null): UUID? {
        val number = callerId() ?: return null
        val call = client.newInvite(
            callerName = number,
            callerNumber = number,
            destinationNumber = destinationE164,
            clientState = "",
            customHeaders = lineId?.let { mapOf(FromLine.HEADER to it) },
        )
        watch(call)
        return call.callId
    }

    fun accept(callId: UUID) {
        val call = client.acceptCall(callId = callId, destinationNumber = callerId().orEmpty())
        watch(call)
    }

    /** Hangs up, or rejects an invite that was not answered. */
    fun endCall(callId: UUID) {
        client.endCall(callId)
    }

    fun setMuted(callId: UUID, muted: Boolean) {
        client.getActiveCalls()[callId]?.setMuteState(muted)
    }

    fun sendDtmf(callId: UUID, digit: String) {
        client.getActiveCalls()[callId]?.dtmf(callId, digit)
    }

    /**
     * Declines a pushed call that this phone has no invite for (yet).
     *
     * Uses the SDK's dedicated decline client: it logs in with `decline_push: true`,
     * Telnyx ends the call for this device, and the client disconnects. Any socket
     * the main client opened for this push is closed first, so it cannot answer.
     */
    suspend fun declineViaPush(pushMetadata: String) {
        if (!intentionallyDisconnected) disconnect()
        declineWithDedicatedClient(context, logins, pushMetadata, pushTokens.currentToken())
    }

    /**
     * Logs in again with a new token before the current one expires, while connected and
     * idle. A call in progress is never interrupted: the refresh waits until it is over.
     */
    private fun scheduleRefresh(expiresAtMillis: Long) {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            // A coroutine delay, not an alarm: in Doze it may run late. A token that expired
            // meanwhile does not drop a live socket; the next login gets a fresh one.
            delay(TokenRefresh.delayMillis(expiresAtMillis, clock()))
            while (client.getActiveCalls().isNotEmpty()) delay(CALL_CHECK_MILLIS)
            if (intentionallyDisconnected) return@launch
            Log.i(TAG, "Login token expires soon; logging in again")
            client.disconnect()
            connect(freshToken = true)
        }
    }

    private fun watch(call: Call) {
        val id = call.callId
        callStateJobs.remove(id)?.cancel()
        callStateJobs[id] = scope.launch {
            call.callStateFlow.collect { state ->
                _events.tryEmit(SessionEvent.CallStateChanged(id, state))
                if (state is CallState.DONE || state is CallState.ERROR) {
                    callStateJobs.remove(id)?.cancel()
                }
            }
        }
    }

    private fun observe(client: TelnyxClient) {
        scope.launch {
            client.connectionStatusFlow.collect { onConnectionStatus(it) }
        }
        scope.launch {
            client.errorFlow.collect { error ->
                if (!TelnyxErrors.isRegistrationError(error.code) || intentionallyDisconnected) return@collect
                val offline = TelnyxErrors.offlineFor(error.code)
                if (offline.kind == OfflineKind.WRONG_CREDENTIALS && !usedFreshToken) {
                    // The cached login token was refused (expired early, or its credential changed):
                    // get a new one from the server once before telling the user.
                    Log.i(TAG, "Telnyx refused the login token; asking the server for a new one")
                    client.disconnect()
                    connect(pushMetadata = lastPushMetadata, freshToken = true)
                    return@collect
                }
                lastError = offline
                _status.value = offline
            }
        }
        scope.launch {
            client.socketResponseFlow.collect { response ->
                if (response.status != SocketStatus.MESSAGERECEIVED) return@collect
                val data = response.data ?: return@collect
                when (data.method) {
                    SocketMethod.INVITE.methodName -> (data.result as? InviteResponse)?.let { invite ->
                        _events.tryEmit(
                            SessionEvent.Invite(
                                callId = invite.callId,
                                callerName = invite.callerIdName.takeIf { it.isNotBlank() },
                                callerNumber = invite.callerIdNumber.takeIf { it.isNotBlank() },
                                lineId = InviteHeaders.lineId(invite.customHeaders.map { it.name to it.value }),
                            ),
                        )
                    }
                    SocketMethod.RINGING.methodName -> (data.result as? RingingResponse)?.let { ringing ->
                        _events.tryEmit(SessionEvent.RemoteRinging(ringing.callId))
                    }
                    SocketMethod.BYE.methodName -> (data.result as? ByeResponse)?.let { bye ->
                        _events.tryEmit(SessionEvent.Bye(bye.callId, bye.sipCode))
                    }
                }
            }
        }
    }

    private fun onConnectionStatus(status: ConnectionStatus) {
        if (intentionallyDisconnected) {
            _status.value = RegistrationStatus.Idle
            return
        }
        // While a new token is being fetched, the old socket closing is not news.
        if (connectJob?.isActive == true && status == ConnectionStatus.DISCONNECTED) return
        _status.value = when (status) {
            ConnectionStatus.CLIENT_READY -> {
                lastError = null
                // A later refusal (after an automatic reconnect) may again try one new token.
                usedFreshToken = false
                RegistrationStatus.Connected
            }
            ConnectionStatus.CONNECTED, ConnectionStatus.RECONNECTING -> RegistrationStatus.Connecting
            ConnectionStatus.DISCONNECTED -> lastError ?: TelnyxErrors.offlineFor(null)
        }
    }

    companion object {
        private const val TAG = "TelnyxSession"
        private const val DECLINE_TIMEOUT_MS = 10_000L
        private const val CALL_CHECK_MILLIS = 60_000L

        fun tokenConfig(login: LoginResult.Ready, fcmToken: String?) = TokenConfig(
            sipToken = login.token.token,
            sipCallerIDName = login.businessNumber,
            sipCallerIDNumber = login.businessNumber,
            fcmToken = fcmToken,
            // The system ringtone comes from the incoming-call notification channel,
            // which respects silent and vibrate mode; the SDK must not play its own.
            ringtone = null,
            ringBackTone = null,
            // SDK debug logs print the login message, which carries the login token.
            logLevel = LogLevel.NONE,
            autoReconnect = true,
        )

        /**
         * Declines a pushed call with a short-lived client that is separate from the
         * app's main one. Safe to call from a broadcast receiver with no app state.
         */
        suspend fun declineWithDedicatedClient(
            context: Context,
            logins: LoginSource,
            pushMetadata: String,
            fcmToken: String?,
        ) {
            val login = logins.login(fresh = false) as? LoginResult.Ready ?: run {
                Log.w(TAG, "Decline via push: no login token")
                return
            }
            val decliner = TelnyxClient.createDeclinePushClient(context.applicationContext)
            try {
                decliner.connectWithDeclinePush(
                    config = tokenConfig(login, fcmToken).copy(autoReconnect = false),
                    txPushMetaData = pushMetadata,
                )
                val done = withTimeoutOrNull(DECLINE_TIMEOUT_MS) {
                    decliner.socketResponseFlow.first { response ->
                        response.status == SocketStatus.ERROR ||
                            (response.status == SocketStatus.MESSAGERECEIVED &&
                                response.data?.result is LoginResponse)
                    }
                }
                if (done == null) Log.w(TAG, "Decline via push timed out")
            } finally {
                decliner.disconnect()
            }
        }
    }
}
