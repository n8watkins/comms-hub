package dev.n8builds.commshub.ui.home

import dev.n8builds.commshub.telnyx.RegistrationStatus

/** Why this phone would not ring for an incoming call while the app is closed. */
enum class RingBlocker {
    /** This build has no Firebase setup, or Firebase has not given the phone a push token yet. */
    NO_PUSH,

    /** The user turned notifications off for the app, so the call alert cannot show. */
    NOTIFICATIONS_OFF,
}

/** What the home status line shows. */
sealed interface HomeStatus {
    /** The phone will ring for calls, whether or not the app is open. */
    data object Ready : HomeStatus

    /** The quiet login to Telnyx failed. [reason] is a short sentence for the user. */
    data class Offline(val reason: String) : HomeStatus

    /** Something on the phone or in the setup would stop calls from ringing. */
    data class Blocked(val blocker: RingBlocker) : HomeStatus
}

/**
 * Decides the home status line.
 *
 * The app holds no socket while closed: a push wakes it for a call. So "ready" means
 * "the phone will ring" (signed in, push token, notifications allowed), not "the socket
 * is up". The socket login happens quietly after the app opens; only its failure shows.
 */
object HomeStatusResolver {
    fun resolve(
        registration: RegistrationStatus,
        pushConfigured: Boolean,
        hasPushToken: Boolean,
        notificationsAllowed: Boolean,
    ): HomeStatus {
        val blocker = when {
            !pushConfigured || !hasPushToken -> RingBlocker.NO_PUSH
            !notificationsAllowed -> RingBlocker.NOTIFICATIONS_OFF
            else -> null
        }
        if (blocker != null) return HomeStatus.Blocked(blocker)
        return when (registration) {
            is RegistrationStatus.Offline -> HomeStatus.Offline(registration.reason)
            // Connected, or on its way: the phone rings either way.
            RegistrationStatus.Connected, RegistrationStatus.Connecting, RegistrationStatus.Idle -> HomeStatus.Ready
        }
    }
}
