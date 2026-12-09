package dev.n8builds.commshub

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.core.telecom.CallsManager
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dev.n8builds.commshub.auth.GoogleSignIn
import dev.n8builds.commshub.auth.GoogleSignInResult
import dev.n8builds.commshub.auth.SignInProblem
import dev.n8builds.commshub.call.CallController
import dev.n8builds.commshub.call.CallNotifications
import dev.n8builds.commshub.data.KeystoreSecretCipher
import dev.n8builds.commshub.data.SessionStore
import dev.n8builds.commshub.data.SharedPreferencesStore
import dev.n8builds.commshub.hub.CallingTokens
import dev.n8builds.commshub.hub.HttpHubApi
import dev.n8builds.commshub.hub.HubApi
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.push.FirebasePushTokens
import dev.n8builds.commshub.system.NetworkMonitor
import dev.n8builds.commshub.telnyx.RegistrationStatus
import dev.n8builds.commshub.telnyx.TelnyxSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The app's objects, created once per process, and the rules that tie them together.
 *
 * Connection policy:
 * - App in the foreground and signed in: stay registered with Telnyx over the socket.
 * - App in the background with no call: disconnect, so Telnyx sends the next call
 *   as a push. That makes background ringing take one well-tested path.
 * - A call in progress keeps the connection whatever the app's state.
 *
 * Sign-in: the owner signs in with Google; the Comms Hub server checks the account and gives
 * this phone a session. Every Telnyx login uses a short-lived login token from the server
 * ([CallingTokens]); the phone never holds a SIP password.
 */
class AppGraph(private val context: Context) {

    /** Main-thread scope for the whole process. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val sessionStore = SessionStore(KeystoreSecretCipher(), SharedPreferencesStore(context))
    val notifications = CallNotifications(context)
    private val network = NetworkMonitor(context)

    private val api: HubApi = HttpHubApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    private val google = GoogleSignIn(BuildConfig.GOOGLE_SERVER_CLIENT_ID)
    val callingTokens = CallingTokens(sessionStore, api, onSessionRevoked = { onMain { onSessionRevoked() } })

    private val pushTokens = FirebasePushTokens(sessionStore)
    val session = TelnyxSession(
        context = context,
        scope = scope,
        pushTokens = pushTokens,
        logins = callingTokens,
        callerId = { sessionStore.load()?.businessNumber },
    )

    private val callsManager = CallsManager(context).also { manager ->
        try {
            manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
        } catch (e: RuntimeException) {
            Log.e(TAG, "Could not register with Android Telecom", e)
        }
    }

    val callController = CallController(
        context = context,
        scope = scope,
        session = session,
        callsManager = callsManager,
        sessionStore = sessionStore,
        logins = callingTokens,
        notifications = notifications,
    )

    private val _signedIn = MutableStateFlow(sessionStore.load() != null)
    val signedIn: StateFlow<Boolean> = _signedIn.asStateFlow()

    /** Why the phone is signed out when it was not the person's own choice, for the sign-in screen. */
    private val _signedOutNotice = MutableStateFlow<SignInProblem?>(null)
    val signedOutNotice: StateFlow<SignInProblem?> = _signedOutNotice.asStateFlow()

    private var inForeground = false

    fun start() {
        notifications.createChannels()
        network.start()
        callController.onCallCleared = { if (!inForeground) session.disconnect() }

        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                inForeground = true
                connectIfSignedIn()
                refreshBusinessNumber()
            }

            override fun onStop(owner: LifecycleOwner) {
                inForeground = false
                if (callController.state.value == null) session.disconnect()
            }
        })

        scope.launch {
            network.online.drop(1).collect { online ->
                if (online) {
                    session.onNetworkAvailable()
                    revokePendingSession()
                } else {
                    session.onNetworkLost()
                }
            }
        }
        scope.launch { revokePendingSession() }
    }

    /** Runs [block] on the main thread; for callbacks that arrive on other threads. */
    fun onMain(block: AppGraph.() -> Unit) {
        scope.launch { block() }
    }

    /**
     * Signs in with Google and gets this phone's session from the server.
     * Returns null when signed in, or what went wrong for the sign-in screen.
     * [activityContext] must be the visible Activity: Google's account chooser opens over it.
     */
    suspend fun signInWithGoogle(activityContext: Context): SignInProblem? {
        if (BuildConfig.HUB_URL.isEmpty() || BuildConfig.GOOGLE_SERVER_CLIENT_ID.isEmpty()) {
            return SignInProblem.NotSetUp(context.getString(R.string.sign_in_error_build_not_set_up))
        }
        // Ask the server first, so the person is not sent to Google only to fail afterwards. The one-time nonce
        // it hands out goes into Google's ID request, so the token that comes back can be used once only.
        val nonce = when (val answer = api.signInNonce()) {
            is HubResult.Failed -> return SignInProblem.from(answer.error)
            is HubResult.Ok -> answer.value
        }
        val google = google.signIn(activityContext, nonce)
        SignInProblem.from(google)?.let { return it }
        val idToken = (google as GoogleSignInResult.Token).idToken
        return when (val answer = api.signInWithGoogle(idToken, deviceName())) {
            is HubResult.Failed -> SignInProblem.from(answer.error)
            is HubResult.Ok -> {
                sessionStore.clearCallingToken()
                sessionStore.save(answer.value.session)
                _signedOutNotice.value = null
                _signedIn.value = true
                if (inForeground) connectIfSignedIn()
                null
            }
        }
    }

    /** Signs out here and ends the session on the server (now, or as soon as it can be reached). */
    fun signOut() {
        val current = sessionStore.load()
        session.disconnect()
        sessionStore.clear()
        _signedIn.value = false
        if (current != null) {
            sessionStore.pendingRevoke = current
            scope.launch { revokePendingSession() }
        }
        scope.launch { google.clearState(context) }
    }

    /** Firebase rotated the token: log in again so Telnyx pushes to the new one. */
    fun onNewPushToken(token: String) {
        if (!pushTokens.onToken(token)) return
        if (sessionStore.load() == null) return
        // A login already on its way picks the new token up by itself.
        if (inForeground && callController.state.value == null && session.status.value == RegistrationStatus.Connected) {
            session.disconnect()
            session.connect()
        }
    }

    /** Retry button on the status line. */
    fun reconnect() {
        if (sessionStore.load() == null) return
        if (callController.state.value != null) return
        session.disconnect()
        session.connect()
    }

    /**
     * For an outgoing call: waits for the socket login (starting it if the app was idle or
     * the last try failed). The home screen shows "ready" from push alone, so a quick tap
     * can come before the login finishes. Returns whether the phone is connected.
     */
    suspend fun awaitConnected(): Boolean {
        when (session.status.value) {
            RegistrationStatus.Connected, RegistrationStatus.Connecting -> Unit
            else -> reconnect()
        }
        val settled = withTimeoutOrNull(CONNECT_WAIT_MS) {
            session.status.first { it == RegistrationStatus.Connected || it is RegistrationStatus.Offline }
        }
        return settled == RegistrationStatus.Connected
    }

    private fun connectIfSignedIn() {
        if (sessionStore.load() == null) return
        if (session.isConnectedOrConnecting || callController.state.value != null) return
        session.connect()
    }

    /** The business number can change on the server; outgoing calls always use the latest. */
    private fun refreshBusinessNumber() {
        val current = sessionStore.load() ?: return
        scope.launch {
            val result = api.businessNumber(current)
            if (result is HubResult.Ok && sessionStore.load()?.deviceId == current.deviceId) {
                sessionStore.updateBusinessNumber(result.value)
            }
        }
    }

    private suspend fun revokePendingSession() {
        val pending = sessionStore.pendingRevoke ?: return
        if (api.signOut(pending) is HubResult.Ok && sessionStore.pendingRevoke?.deviceId == pending.deviceId) {
            sessionStore.pendingRevoke = null
        }
    }

    /** The server no longer knows this session (removed in the Hub): sign out here too. */
    private fun onSessionRevoked() {
        if (sessionStore.load() == null) return
        session.disconnect()
        sessionStore.clear()
        _signedOutNotice.value = SignInProblem.SignedOutRemotely
        _signedIn.value = false
    }

    private fun deviceName(): String {
        val model = Build.MODEL.orEmpty().trim()
        val maker = Build.MANUFACTURER.orEmpty().trim()
        return when {
            model.isEmpty() -> "Android phone"
            maker.isEmpty() || model.startsWith(maker, ignoreCase = true) -> model
            else -> "${maker.replaceFirstChar { it.uppercase() }} $model"
        }
    }

    private companion object {
        const val TAG = "AppGraph"
        const val CONNECT_WAIT_MS = 15_000L
    }
}
