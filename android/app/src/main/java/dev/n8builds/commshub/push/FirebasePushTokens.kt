package dev.n8builds.commshub.push

import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.data.CredentialStore
import dev.n8builds.commshub.telnyx.PushTokenProvider
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Supplies the FCM registration token for the Telnyx login.
 *
 * Firebase Messaging 26 delivers the token through
 * [CommsHubMessagingService.onRegistered] after [FirebaseMessaging.register];
 * the token is kept in [CredentialStore] so later logins do not wait for Firebase.
 *
 * A build made with the example Firebase config has no working Firebase project,
 * so it never contacts Firebase and logs in without push.
 */
class FirebasePushTokens(private val store: CredentialStore) : PushTokenProvider {

    private val latest = MutableStateFlow(store.fcmToken)

    override suspend fun currentToken(): String? {
        if (!BuildConfig.PUSH_CONFIGURED) return null
        latest.value?.let {
            requestRegistration()
            return it
        }
        requestRegistration()
        return withTimeoutOrNull(FIRST_TOKEN_TIMEOUT_MS) { latest.filterNotNull().first() }
    }

    /** Called by the messaging service. Returns true when the token changed. */
    fun onToken(token: String): Boolean {
        val changed = token != store.fcmToken
        store.fcmToken = token
        latest.value = token
        return changed
    }

    private fun requestRegistration() {
        FirebaseMessaging.getInstance().register().addOnFailureListener { error ->
            Log.w(TAG, "Firebase registration failed", error)
        }
    }

    private companion object {
        const val TAG = "FirebasePushTokens"
        const val FIRST_TOKEN_TIMEOUT_MS = 10_000L
    }
}
