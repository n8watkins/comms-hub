package dev.n8builds.commshub.hub

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallingToken
import dev.n8builds.commshub.data.SessionStore
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** What the Telnyx login needs: a login token and the number to show on outgoing calls. */
sealed interface LoginResult {
    data class Ready(val token: CallingToken, val businessNumber: String?) : LoginResult

    /** No session on this phone (never signed in, or signed out). */
    data object SignedOut : LoginResult

    data class Failed(val error: HubError) : LoginResult
}

/** Supplies Telnyx login tokens. [TelnyxSession] asks for one before every login. */
fun interface LoginSource {
    /** A token valid for a while yet; [fresh] skips the cached one (Telnyx just refused it). */
    suspend fun login(fresh: Boolean): LoginResult
}

/**
 * Gets Telnyx login tokens from the server and keeps the current one, encrypted, until shortly
 * before it expires. That keeps a call push fast (no server round trip while the phone rings),
 * and lets the app register again on its own, with no one at the phone, for as long as the
 * session is valid.
 *
 * When the server says the session was revoked, [onSessionRevoked] signs the phone out.
 */
class CallingTokens(
    private val store: SessionStore,
    private val api: HubApi,
    private val onSessionRevoked: (AppSession) -> Unit,
    private val clock: () -> Long = System::currentTimeMillis,
) : LoginSource {

    private val mutex = Mutex()

    override suspend fun login(fresh: Boolean): LoginResult = mutex.withLock {
        val session = store.load() ?: return LoginResult.SignedOut
        val cached = store.loadCallingToken()
        if (!fresh && cached != null && usable(cached)) return LoginResult.Ready(cached, session.businessNumber)
        when (val result = api.callingToken(session)) {
            is HubResult.Ok -> {
                store.saveCallingToken(result.value)
                LoginResult.Ready(result.value, session.businessNumber)
            }
            is HubResult.Failed -> {
                if (result.error == HubError.SessionRevoked) {
                    onSessionRevoked(session)
                    LoginResult.SignedOut
                } else {
                    LoginResult.Failed(result.error)
                }
            }
        }
    }

    /** Whether [token] is still good long enough for a login and a call setup. */
    fun usable(token: CallingToken): Boolean = token.expiresAtMillis - clock() > MIN_REMAINING_MILLIS

    companion object {
        /** A cached token is used only with at least this much life left. */
        const val MIN_REMAINING_MILLIS = 15 * 60 * 1000L

        /** A connected phone logs in again with a new token this long before the old one expires. */
        const val REFRESH_BEFORE_MILLIS = 10 * 60 * 1000L
    }
}
