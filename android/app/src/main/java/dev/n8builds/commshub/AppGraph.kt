package dev.n8builds.commshub

import android.content.Context
import android.util.Log
import androidx.core.telecom.CallsManager
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dev.n8builds.commshub.call.CallController
import dev.n8builds.commshub.call.CallNotifications
import dev.n8builds.commshub.data.CredentialStore
import dev.n8builds.commshub.data.Credentials
import dev.n8builds.commshub.data.KeystoreSecretCipher
import dev.n8builds.commshub.data.SharedPreferencesStore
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
import kotlinx.coroutines.launch

/**
 * The app's objects, created once per process, and the rules that tie them together.
 *
 * Connection policy:
 * - App in the foreground and signed in: stay registered with Telnyx over the socket.
 * - App in the background with no call: disconnect, so Telnyx sends the next call
 *   as a push. That makes background ringing take one well-tested path.
 * - A call in progress keeps the connection whatever the app's state.
 */
class AppGraph(private val context: Context) {

    /** Main-thread scope for the whole process. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val credentialStore = CredentialStore(KeystoreSecretCipher(), SharedPreferencesStore(context))
    val notifications = CallNotifications(context)
    private val network = NetworkMonitor(context)

    private val pushTokens = FirebasePushTokens(credentialStore)
    val session = TelnyxSession(context, scope, pushTokens)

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
        credentialStore = credentialStore,
        notifications = notifications,
    )

    private val _signedIn = MutableStateFlow(credentialStore.load() != null)
    val signedIn: StateFlow<Boolean> = _signedIn.asStateFlow()

    private var inForeground = false

    fun start() {
        notifications.createChannels()
        network.start()
        callController.onCallCleared = { if (!inForeground) session.disconnect() }

        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                inForeground = true
                connectIfSignedIn()
            }

            override fun onStop(owner: LifecycleOwner) {
                inForeground = false
                if (callController.state.value == null) session.disconnect()
            }
        })

        scope.launch {
            network.online.drop(1).collect { online ->
                if (online) session.onNetworkAvailable() else session.onNetworkLost()
            }
        }
    }

    /** Runs [block] on the main thread; for callbacks that arrive on other threads. */
    fun onMain(block: AppGraph.() -> Unit) {
        scope.launch { block() }
    }

    /**
     * Checks [credentials] with Telnyx and saves them only if Telnyx accepts them.
     * Returns the resulting status for the sign-in screen.
     */
    suspend fun signIn(credentials: Credentials): RegistrationStatus {
        val result = session.verify(credentials)
        if (result == RegistrationStatus.Connected) {
            credentialStore.save(credentials)
            _signedIn.value = true
        }
        return result
    }

    fun signOut() {
        session.disconnect()
        credentialStore.clear()
        _signedIn.value = false
    }

    /** Firebase rotated the token: log in again so Telnyx pushes to the new one. */
    fun onNewPushToken(token: String) {
        if (!pushTokens.onToken(token)) return
        val credentials = credentialStore.load() ?: return
        // A login already on its way picks the new token up by itself.
        if (inForeground && callController.state.value == null && session.status.value == RegistrationStatus.Connected) {
            session.disconnect()
            session.connect(credentials)
        }
    }

    /** Retry button on the status line. */
    fun reconnect() {
        val credentials = credentialStore.load() ?: return
        if (callController.state.value != null) return
        session.disconnect()
        session.connect(credentials)
    }

    private fun connectIfSignedIn() {
        val credentials = credentialStore.load() ?: return
        if (session.isConnectedOrConnecting || callController.state.value != null) return
        session.connect(credentials)
    }

    private companion object {
        const val TAG = "AppGraph"
    }
}
