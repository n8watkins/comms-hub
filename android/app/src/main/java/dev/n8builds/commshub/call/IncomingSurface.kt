package dev.n8builds.commshub.call

/**
 * Where a ringing incoming call shows, so there is always exactly one Answer on screen.
 *
 * The rule, like the system phone app:
 * - Comms Hub on screen (unlocked): the call screen, and the call notification stays quiet (no banner).
 * - Locked or screen off: the full-screen call screen, through the notification's full-screen intent.
 * - Unlocked, in another app or on the home screen: the heads-up banner only, no screen takeover.
 *
 * Whichever shows, the ringtone and vibration come from the app's own ringer ([RingingController]),
 * never from the notification, so no choice here can make a call ring silently.
 */
enum class IncomingSurface {
    /** The app opens (or keeps) its call screen; the notification is posted quietly, without a banner. */
    CALL_SCREEN,

    /** The notification alerts with its full-screen intent; Android opens the call screen over the lock screen. */
    FULL_SCREEN,

    /**
     * The notification alerts as a banner. It still carries the full-screen intent, which Android only uses
     * while the phone is locked or the screen is off, and which it turns into a banner when the full-screen
     * permission is off.
     */
    HEADS_UP,

    /** Nothing can show the call: it is turned away, so it reaches the receptionist at once. */
    NONE,
}

/** Where the call screen is for the ringing call. */
enum class CallScreenState {
    /** Not opened for this call yet. */
    NOT_OPENED,

    /** On screen now. */
    SHOWING,

    /** It was on screen for this call and the owner left it (Home, Back, another app) while it still rings. */
    LEFT,
}

/** What the phone allows and shows when the choice is made. Read on the phone by [AndroidSurfaceConditions]. */
data class SurfaceConditions(
    /** One of the app's screens is started (visible), call screen or not. */
    val appOnScreen: Boolean,
    /** The screen is on (`PowerManager.isInteractive`). */
    val interactive: Boolean,
    /** The lock screen is up (`KeyguardManager.isKeyguardLocked`). */
    val locked: Boolean,
    /** The incoming-call notification can appear (see [CallNotifications.incomingCallCanShow]). */
    val callNotificationCanShow: Boolean,
    /** Android lets the app open a screen through a full-screen intent (`canUseFullScreenIntent`, Android 14+). */
    val fullScreenAllowed: Boolean,
)

object IncomingSurfaces {

    fun choose(screen: CallScreenState, conditions: SurfaceConditions): IncomingSurface {
        val inUse = conditions.interactive && !conditions.locked
        return when {
            screen == CallScreenState.SHOWING -> IncomingSurface.CALL_SCREEN
            // Only for a call that has not shown its screen yet: after the owner left it, it does not jump back.
            screen == CallScreenState.NOT_OPENED && conditions.appOnScreen && inUse -> IncomingSurface.CALL_SCREEN
            !conditions.callNotificationCanShow -> IncomingSurface.NONE
            inUse -> IncomingSurface.HEADS_UP
            conditions.fullScreenAllowed -> IncomingSurface.FULL_SCREEN
            // Without the full-screen permission Android shows a lasting banner, also on the lock screen.
            else -> IncomingSurface.HEADS_UP
        }
    }

    /** The notification is posted without a banner, sound or full-screen intent: the call screen is up. */
    fun isQuiet(surface: IncomingSurface?): Boolean = surface == IncomingSurface.CALL_SCREEN

    /**
     * The notification must alert once more: the owner left the call screen while the phone is in use, so the
     * banner comes back with its Answer. Not when the screen went off (the call screen is still the top screen
     * and shows again when the screen comes on), so pressing the power button does not reopen anything.
     */
    fun alertsAgain(previous: IncomingSurface?, next: IncomingSurface): Boolean =
        previous == IncomingSurface.CALL_SCREEN && next == IncomingSurface.HEADS_UP
}
