package dev.n8builds.commshub.call

/** The phone's ringer switch, as Android reports it (`AudioManager.getRingerMode`). */
enum class RingerMode { NORMAL, VIBRATE, SILENT }

/** What Do Not Disturb lets through right now, for a call from someone who may not be a contact. */
enum class CallInterruptions {
    /** Do Not Disturb is off. */
    ALL,

    /** Do Not Disturb is on, and calls from anyone are allowed through. */
    CALLS_FROM_ANYONE,

    /**
     * Do Not Disturb is on, and only some callers (contacts, starred contacts, repeat callers) or none
     * get through. The app cannot tell whether this caller is one of them without the contacts
     * permission, so it stays quiet, as the business line rings for callers who are mostly not contacts.
     */
    SOME_OR_NONE,
}

/** What the ringer should do for one incoming call. */
data class RingDecision(val sound: Boolean, val vibrate: Boolean) {
    val silent: Boolean get() = !sound && !vibrate

    companion object {
        val QUIET = RingDecision(sound = false, vibrate = false)
    }
}

/**
 * Decides how an incoming call rings, following the phone's settings the way the system phone app does:
 * - Ringer on: the ringtone, and vibration when the phone's "vibrate while ringing" setting is on.
 * - Vibrate: vibration only.
 * - Silent: neither.
 * - Do Not Disturb: neither, unless it lets calls from anyone through.
 *
 * Volumes are not decided here: the ringtone plays on the ring stream, so the ring volume applies, and
 * the vibration uses the ringtone vibration usage, so the phone's ring vibration strength applies.
 */
object RingPolicy {

    fun decide(
        ringerMode: RingerMode,
        interruptions: CallInterruptions,
        vibrateWhileRinging: Boolean,
    ): RingDecision {
        if (interruptions == CallInterruptions.SOME_OR_NONE) return RingDecision.QUIET
        return when (ringerMode) {
            RingerMode.NORMAL -> RingDecision(sound = true, vibrate = vibrateWhileRinging)
            RingerMode.VIBRATE -> RingDecision(sound = false, vibrate = true)
            RingerMode.SILENT -> RingDecision.QUIET
        }
    }
}
