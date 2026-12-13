package dev.n8builds.commshub.ui.call

import android.media.AudioManager
import android.view.KeyEvent
import dev.n8builds.commshub.call.CallSession

/**
 * What the hardware keys do on the call screen, like the system phone app.
 *
 * - While an incoming call rings: a volume key silences the ring and the call goes on ringing
 *   ([dev.n8builds.commshub.call.RingingController.silence]); it changes no volume.
 * - Once a call is answered, dialing or connected: the volume keys change the call volume (the voice
 *   call stream).
 * - The power button is not seen here: Android keeps it. It turns the screen off, which silences a ring
 *   (`AndroidRingEnvironment.watchScreenOff`) and never ends a call by itself.
 */
object CallKeys {

    fun isVolumeKey(keyCode: Int): Boolean =
        keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
            keyCode == KeyEvent.KEYCODE_VOLUME_MUTE

    /** The stream the volume keys control on the call screen for [call] (`Activity.setVolumeControlStream`). */
    fun volumeStream(call: CallSession?): Int = when {
        call == null || call.isEnded -> AudioManager.USE_DEFAULT_STREAM_TYPE
        call.isIncoming && call.isRinging -> AudioManager.STREAM_RING
        else -> AudioManager.STREAM_VOICE_CALL
    }

    /**
     * Whether the call screen keeps the screen on: while an incoming call rings, so the screen only goes off
     * for the power button (which then silences the ring), not for the screen timeout.
     */
    fun keepsScreenOn(call: CallSession?): Boolean = call != null && call.isIncoming && call.isRinging
}
