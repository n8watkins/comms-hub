package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.KeyValueStore
import dev.n8builds.commshub.data.OwnerHttp
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** `PUT /api/push/token`: tells the Worker where to send this phone's notifications. */
fun interface PushTokenApi {
    suspend fun register(session: AppSession, token: String): HubResult<Unit>
}

class HttpPushTokenApi(baseUrl: String, isOnline: () -> Boolean) : PushTokenApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun register(session: AppSession, token: String): HubResult<Unit> =
        http.request("PUT", "/api/push/token", session, jsonBody = HubResponses.json(mapOf("token" to token))) { Unit }
}

/**
 * Keeps the Worker's copy of this phone's FCM id current. The same id Telnyx gets for call pushes is registered with
 * the Worker, for message, voicemail and meeting notifications ([HubNotifications]).
 *
 * It registers after sign-in, when Firebase hands out a new id, and when the app comes to the front, but only when
 * the pair (session, id) changed since the last time the Worker accepted it, so an ordinary start sends nothing.
 * Signing out needs no call: the server deletes the session row and the id with it.
 */
class PushRegistration(
    private val api: PushTokenApi,
    private val store: KeyValueStore,
    private val session: () -> AppSession?,
    private val currentToken: suspend () -> String?,
    private val onSessionRevoked: () -> Unit,
) {
    /** Registers when needed. Returns true when the Worker has this phone's current id. */
    suspend fun sync(): Boolean {
        val current = session() ?: return false
        val token = currentToken()?.takeIf { it.isNotBlank() } ?: return false
        val key = registered(current, token)
        if (store.getString(KEY_REGISTERED) == key) return true
        return when (val result = api.register(current, token)) {
            is HubResult.Ok -> {
                store.putString(KEY_REGISTERED, key)
                true
            }
            is HubResult.Failed -> {
                if (result.error == HubError.SessionRevoked) onSessionRevoked()
                false
            }
        }
    }

    /** Signed out: the next session registers again. */
    fun forget() = store.remove(KEY_REGISTERED)

    companion object {
        const val KEY_REGISTERED = "push_registered.v1"

        /** What was registered, without keeping the session token: the device id and the FCM id's hash. */
        fun registered(session: AppSession, token: String): String = "${session.deviceId}|${token.hashCode()}"
    }
}
