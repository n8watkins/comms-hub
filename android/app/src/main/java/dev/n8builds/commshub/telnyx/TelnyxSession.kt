package dev.n8builds.commshub.telnyx

import android.content.Context
import android.util.Log
import com.telnyx.webrtc.sdk.Call
import com.telnyx.webrtc.sdk.CredentialConfig
import com.telnyx.webrtc.sdk.TelnyxClient
import com.telnyx.webrtc.sdk.model.CallState
import com.telnyx.webrtc.sdk.model.ConnectionStatus
import com.telnyx.webrtc.sdk.model.LogLevel
import com.telnyx.webrtc.sdk.model.SocketMethod
import com.telnyx.webrtc.sdk.model.SocketStatus
import com.telnyx.webrtc.sdk.verto.receive.ByeResponse
import com.telnyx.webrtc.sdk.verto.receive.InviteResponse
import com.telnyx.webrtc.sdk.verto.receive.LoginResponse
import com.telnyx.webrtc.sdk.verto.receive.RingingResponse
import dev.n8builds.commshub.data.Credentials
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/** Something the Telnyx socket told the app about a call. */
sealed interface SessionEvent {
    data class Invite(val callId: UUID, val callerName: String?, val callerNumber: String?) : SessionEvent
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
 * The SDK log level is always [LogLevel.NONE]: SDK debug logs print the login message,
 * and the login message carries the SIP password.
 */
class TelnyxSession(
    private val context: Context,
    private val scope: CoroutineScope,
    private val pushTokens: PushTokenProvider,
) {
    private val client: TelnyxClient by lazy { TelnyxClient(context.applicationContext).also(::observe) }

    private val _status = MutableStateFlow<RegistrationStatus>(RegistrationStatus.Idle)
    val status: StateFlow<RegistrationStatus> = _status.asStateFlow()

    private val _events = MutableSharedFlow<SessionEvent>(extraBufferCapacity = 64)
    val events: SharedFlow<SessionEvent> = _events.asSharedFlow()

    private var credentials: Credentials? = null
    private var intentionallyDisconnected = true
    private var lastError: RegistrationStatus.Offline? = null
    private var connectJob: Job? = null
    private val callStateJobs = mutableMapOf<UUID, Job>()

    /** True while the socket is up or on its way up, so a second connect must not replace it. */
    val isConnectedOrConnecting: Boolean
        get() = _status.value == RegistrationStatus.Connected || _status.value == RegistrationStatus.Connecting

    /**
     * Connects and registers. [pushMetadata] is the raw `metadata` of a call push:
     * with it, Telnyx re-sends that call's invite as soon as the login completes.
     */
    fun connect(credentials: Credentials, pushMetadata: String? = null) {
        this.credentials = credentials
        intentionallyDisconnected = false
        lastError = null
        _status.value = RegistrationStatus.Connecting
        connectJob?.cancel()
        connectJob = scope.launch {
            val token = pushTokens.currentToken()
            if (intentionallyDisconnected) return@launch
            client.connect(
                credentialConfig = credentialConfig(credentials, token),
                txPushMetaData = pushMetadata,
                autoLogin = true,
            )
        }
    }

    /** Disconnects on purpose (signed out, or the app went to the background with no call). */
    fun disconnect() {
        intentionallyDisconnected = true
        connectJob?.cancel()
        _status.value = RegistrationStatus.Idle
        if (credentials != null) client.disconnect()
    }

    /**
     * Connects with [candidate] and waits until Telnyx accepts or rejects it.
     * Used by sign-in, so wrong credentials are caught before they are saved.
     */
    suspend fun verify(candidate: Credentials): RegistrationStatus {
        connect(candidate)
        // A plain "disconnected" can be the previous socket closing; only a definite
        // answer (registered, or an error with a reason) ends the wait.
        val result = withTimeoutOrNull(VERIFY_TIMEOUT_MS) {
            status.filter {
                it == RegistrationStatus.Connected ||
                    (it is RegistrationStatus.Offline && it.kind != OfflineKind.OTHER)
            }.first()
        } ?: RegistrationStatus.Offline("Telnyx did not answer in time", OfflineKind.SERVER)
        if (result != RegistrationStatus.Connected) disconnect()
        return result
    }

    /** Called when the network comes back: reconnect if we were meant to be online. */
    fun onNetworkAvailable() {
        val creds = credentials ?: return
        if (intentionallyDisconnected || isConnectedOrConnecting) return
        connect(creds)
    }

    fun onNetworkLost() {
        if (intentionallyDisconnected) return
        if (_status.value != RegistrationStatus.Connected) {
            _status.value = TelnyxErrors.offlineFor(TelnyxErrors.NETWORK_OFFLINE)
        }
    }

    fun placeCall(destinationE164: String): UUID {
        val creds = checkNotNull(credentials) { "Not signed in" }
        val call = client.newInvite(
            callerName = creds.callerIdNumber,
            callerNumber = creds.callerIdNumber,
            destinationNumber = destinationE164,
            clientState = "",
        )
        watch(call)
        return call.callId
    }

    fun accept(callId: UUID) {
        val creds = checkNotNull(credentials) { "Not signed in" }
        val call = client.acceptCall(callId = callId, destinationNumber = creds.callerIdNumber)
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
    suspend fun declineViaPush(credentials: Credentials, pushMetadata: String) {
        if (!intentionallyDisconnected) disconnect()
        declineWithDedicatedClient(context, credentials, pushMetadata, pushTokens.currentToken())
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
                if (TelnyxErrors.isRegistrationError(error.code) && !intentionallyDisconnected) {
                    val offline = TelnyxErrors.offlineFor(error.code)
                    lastError = offline
                    _status.value = offline
                }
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
        _status.value = when (status) {
            ConnectionStatus.CLIENT_READY -> {
                lastError = null
                RegistrationStatus.Connected
            }
            ConnectionStatus.CONNECTED, ConnectionStatus.RECONNECTING -> RegistrationStatus.Connecting
            ConnectionStatus.DISCONNECTED -> lastError ?: TelnyxErrors.offlineFor(null)
        }
    }

    companion object {
        private const val TAG = "TelnyxSession"
        private const val VERIFY_TIMEOUT_MS = 20_000L
        private const val DECLINE_TIMEOUT_MS = 10_000L

        fun credentialConfig(credentials: Credentials, fcmToken: String?) = CredentialConfig(
            sipUser = credentials.sipUsername,
            sipPassword = credentials.sipPassword,
            sipCallerIDName = credentials.callerIdNumber,
            sipCallerIDNumber = credentials.callerIdNumber,
            fcmToken = fcmToken,
            // The system ringtone comes from the incoming-call notification channel,
            // which respects silent and vibrate mode; the SDK must not play its own.
            ringtone = null,
            ringBackTone = null,
            logLevel = LogLevel.NONE,
            autoReconnect = true,
        )

        /**
         * Declines a pushed call with a short-lived client that is separate from the
         * app's main one. Safe to call from a broadcast receiver with no app state.
         */
        suspend fun declineWithDedicatedClient(
            context: Context,
            credentials: Credentials,
            pushMetadata: String,
            fcmToken: String?,
        ) {
            val decliner = TelnyxClient.createDeclinePushClient(context.applicationContext)
            try {
                decliner.connectWithDeclinePush(
                    config = credentialConfig(credentials, fcmToken).copy(autoReconnect = false),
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
