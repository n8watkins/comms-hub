package dev.n8builds.commshub.call

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The sound and vibration a ringing call plays. The Android version is [AndroidRingOutputs]. */
interface RingOutputs {
    /** Starts the chosen ringtone in a loop. Returns false when nothing could be played. */
    fun startSound(): Boolean
    fun stopSound()
    fun startVibration()
    fun stopVibration()
}

/**
 * The app's ringer: while an incoming call rings, it plays the ringtone in a loop and vibrates, as the
 * phone's settings allow ([RingPolicy]), and stops both the moment the call stops ringing, whatever
 * stopped it (answered here or by a headset, declined, the caller hung up, a missed-call or
 * answered-elsewhere push, a failure).
 *
 * It renders [CallController.state] (see [onCall]) and nothing else decides about a call here; the
 * incoming notification itself is silent. A "Test ring" ([startTest]) uses the same path; a real call
 * always takes over from a test. All methods run on the main thread.
 *
 * When the process ends, Android stops both on its own: the ringtone player lives in this process,
 * and the vibration is tied to it.
 */
class RingingController(
    private val outputs: RingOutputs,
    /** Reads the phone's ringer mode and Do Not Disturb at the moment ringing starts. */
    private val decide: () -> RingDecision,
    private val scope: CoroutineScope,
    /** A safety stop, in case a call were left ringing by mistake: no phone rings this long. */
    private val maxRingMillis: Long = MAX_RING_MILLIS,
) {
    /** What is playing now; null when nothing is. */
    private val _playing = MutableStateFlow<RingDecision?>(null)
    val playing: StateFlow<RingDecision?> = _playing.asStateFlow()

    /** The ringing call's local id, or [TEST_KEY], or null. */
    private var current: String? = null
    private var ringingCall: String? = null
    private var testRequested = false
    private var silenced = false
    private var safetyStop: Job? = null

    /** The current call, from [CallController.state]. */
    fun onCall(call: CallSession?) {
        ringingCall = call?.takeIf { it.isIncoming && it.isRinging }?.localId
        update()
    }

    /** Rings as for a call, until [stopTest]. A real call takes over at once. */
    fun startTest() {
        testRequested = true
        update()
    }

    fun stopTest() {
        testRequested = false
        update()
    }

    /**
     * Silences the ring now, like the system phone app does for a volume key or the power button: the
     * ringtone and the vibration stop, and the call itself goes on ringing (Answer and Decline still work,
     * and the caller notices nothing). The one "silence this ring" action: the call screen calls it for a
     * volume key, and the screen-off watcher for the power button.
     *
     * It acts only on an incoming call that rings here (or the test ring), never on an outgoing call or a
     * call in progress. Calling it again changes nothing, and the next call rings again as usual.
     *
     * Returns true while an incoming call (or the test ring) rings, silenced now or before, so a volume key
     * can be kept from changing a volume as well; false when nothing rings here.
     */
    fun silence(): Boolean {
        if (current == null) return false
        silenced = true
        stopOutputs()
        return true
    }

    /** True once [silence] quieted the ringing call; false again for the next call. */
    val isSilenced: Boolean get() = current != null && silenced

    /** The ringer switch or Do Not Disturb changed while ringing: follow it. */
    fun onRingerSettingsChanged() {
        if (current == null || silenced) return
        stopOutputs()
        startOutputs()
    }

    fun release() {
        ringingCall = null
        testRequested = false
        update()
    }

    private fun update() {
        val target = ringingCall ?: TEST_KEY.takeIf { testRequested }
        if (target == current) return
        stopOutputs()
        safetyStop?.cancel()
        current = target
        silenced = false
        if (target == null) return
        startOutputs()
        safetyStop = scope.launch {
            delay(maxRingMillis)
            silence()
        }
    }

    private fun startOutputs() {
        val decision = decide()
        val sound = decision.sound && outputs.startSound()
        if (decision.vibrate) outputs.startVibration()
        _playing.value = RingDecision(sound = sound, vibrate = decision.vibrate)
    }

    private fun stopOutputs() {
        val was = _playing.value ?: return
        if (was.sound) outputs.stopSound()
        if (was.vibrate) outputs.stopVibration()
        _playing.value = null
    }

    companion object {
        const val TEST_KEY = "test-ring"

        /** Telnyx gives up on an unanswered call well before this. */
        const val MAX_RING_MILLIS = 120_000L
    }
}
