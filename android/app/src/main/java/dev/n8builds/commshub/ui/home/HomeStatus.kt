package dev.n8builds.commshub.ui.home

import dev.n8builds.commshub.telnyx.RegistrationStatus

/** Why this phone would not ring for an incoming call while the app is closed. */
enum class RingBlocker {
    /** This build has no Firebase setup, or Firebase has not given the phone a push token yet. */
    NO_PUSH,

    /** The user turned notifications off for the app, so the call alert cannot show. */
    NOTIFICATIONS_OFF,
}

/** How a call reaches the phone while the app is closed, for the line under "Ready". */
enum class ReadyVia {
    /** A push wakes the app ("Calls ring even when the app is closed"). */
    PUSH,

    /** The background connection is up; push is the backup. */
    BACKGROUND_CONNECTION,

    /** The background connection is up, and there is no push to fall back on. */
    BACKGROUND_CONNECTION_NO_PUSH,
}

/** What the home status line shows. */
sealed interface HomeStatus {
    /** The phone will ring for calls, whether or not the app is open. */
    data class Ready(val via: ReadyVia) : HomeStatus

    /** The quiet login to Telnyx failed. [reason] is a short sentence for the user. */
    data class Offline(val reason: String) : HomeStatus

    /** Something on the phone or in the setup would stop calls from ringing. */
    data class Blocked(val blocker: RingBlocker) : HomeStatus
}

/**
 * Decides the home status line.
 *
 * "Ready" means "the phone will ring", not "the socket is up". It rings by push while the app is
 * closed, and also over the background connection when that is running and logged in. The
 * socket login happens quietly; only its failure shows.
 */
object HomeStatusResolver {
    fun resolve(
        registration: RegistrationStatus,
        pushConfigured: Boolean,
        hasPushToken: Boolean,
        notificationsAllowed: Boolean,
        backgroundConnection: Boolean,
    ): HomeStatus {
        val pushReady = pushConfigured && hasPushToken
        val liveInBackground = backgroundConnection && registration == RegistrationStatus.Connected
        val blocker = when {
            !pushReady && !liveInBackground -> RingBlocker.NO_PUSH
            !notificationsAllowed -> RingBlocker.NOTIFICATIONS_OFF
            else -> null
        }
        if (blocker != null) return HomeStatus.Blocked(blocker)
        return when (registration) {
            is RegistrationStatus.Offline -> HomeStatus.Offline(registration.reason)
            // Connected, or on its way: the phone rings either way.
            RegistrationStatus.Connected, RegistrationStatus.Connecting, RegistrationStatus.Idle -> HomeStatus.Ready(
                when {
                    !liveInBackground -> ReadyVia.PUSH
                    pushReady -> ReadyVia.BACKGROUND_CONNECTION
                    else -> ReadyVia.BACKGROUND_CONNECTION_NO_PUSH
                },
            )
        }
    }
}
