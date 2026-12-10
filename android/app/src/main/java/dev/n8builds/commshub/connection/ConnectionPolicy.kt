package dev.n8builds.commshub.connection

import dev.n8builds.commshub.hub.CallingTokens
import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus

/**
 * When the app keeps its Telnyx login, as plain rules so they are unit tested.
 *
 * There is one socket, owned by [dev.n8builds.commshub.telnyx.TelnyxSession]. These rules
 * only decide whether it should be up, and whether [StayConnectedService] should keep the
 * process alive in the background to hold it.
 */
object ConnectionPolicy {

    /** The background service runs while signed in with "Stay connected in the background" on. */
    fun serviceShouldRun(signedIn: Boolean, stayConnected: Boolean): Boolean = signedIn && stayConnected

    /**
     * Whether the socket should be up. Without a reason to hold it (app on screen, a call, or the
     * background service), the app disconnects and Telnyx delivers the next call as a push.
     */
    fun socketWanted(
        signedIn: Boolean,
        inForeground: Boolean,
        callInProgress: Boolean,
        serviceRunning: Boolean,
    ): Boolean = signedIn && (inForeground || callInProgress || serviceRunning)

    /**
     * Whether the app should try again by itself after the login failed. The Telnyx SDK already
     * retries a dropped socket for about a minute; this covers what it gives up on. With no
     * network there is nothing to try: the network callback reconnects when it comes back.
     */
    fun shouldRetry(status: RegistrationStatus, online: Boolean): Boolean =
        status is RegistrationStatus.Offline && online && status.kind != OfflineKind.NO_NETWORK
}

/**
 * The wait before each automatic retry: doubling from [baseMillis] and capped at [capMillis],
 * so a server that stays down is tried a few times an hour, never in a tight loop.
 * [jitter] spreads retries a little so many failures do not line up; tests pass none.
 */
class ReconnectBackoff(
    private val baseMillis: Long = BASE_MILLIS,
    private val capMillis: Long = CAP_MILLIS,
    private val jitter: (Long) -> Long = { 0L },
) {
    init {
        require(baseMillis > 0 && capMillis >= baseMillis)
    }

    /** The wait before retry number [attempt], counted from 0. */
    fun delayFor(attempt: Int): Long {
        val shift = attempt.coerceIn(0, MAX_SHIFT)
        val raw = (baseMillis shl shift).coerceAtMost(capMillis)
        return (raw + jitter(raw)).coerceIn(baseMillis, capMillis)
    }

    companion object {
        /** Long enough that the SDK's own quick retries (1, 2 and 4 seconds) finish first. */
        const val BASE_MILLIS = 10_000L
        const val CAP_MILLIS = 10 * 60 * 1000L

        /** Beyond this the doubled value is past any cap; also keeps the shift from overflowing. */
        private const val MAX_SHIFT = 20
    }
}

/** When a connected phone logs in again with a new token. */
object TokenRefresh {

    /** Never sooner than this, so a token that is nearly spent cannot cause a login loop. */
    const val MIN_DELAY_MILLIS = 60_000L

    /** How long to wait before logging in again with a fresh token. */
    fun delayMillis(expiresAtMillis: Long, nowMillis: Long): Long =
        (expiresAtMillis - CallingTokens.REFRESH_BEFORE_MILLIS - nowMillis).coerceAtLeast(MIN_DELAY_MILLIS)
}
