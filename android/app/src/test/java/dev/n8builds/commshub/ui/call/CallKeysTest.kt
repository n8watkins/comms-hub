package dev.n8builds.commshub.ui.call

import android.media.AudioManager
import android.view.KeyEvent
import dev.n8builds.commshub.call.CallDirection
import dev.n8builds.commshub.call.CallEvent
import dev.n8builds.commshub.call.CallPhase
import dev.n8builds.commshub.call.CallReducer
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.call.EndReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallKeysTest {

    private val ringing = CallSession(
        localId = "a",
        direction = CallDirection.INCOMING,
        remoteNumber = "+15555550100",
        remoteName = null,
        phase = CallPhase.Ringing,
    )
    private val answered = CallReducer.reduce(ringing, CallEvent.AnswerRequested)!!
    private val connected = CallReducer.reduce(answered, CallEvent.MediaActive(nowMillis = 1))!!

    @Test
    fun `the volume keys are up, down and mute, nothing else`() {
        assertTrue(CallKeys.isVolumeKey(KeyEvent.KEYCODE_VOLUME_UP))
        assertTrue(CallKeys.isVolumeKey(KeyEvent.KEYCODE_VOLUME_DOWN))
        assertTrue(CallKeys.isVolumeKey(KeyEvent.KEYCODE_VOLUME_MUTE))
        assertFalse(CallKeys.isVolumeKey(KeyEvent.KEYCODE_POWER))
        assertFalse(CallKeys.isVolumeKey(KeyEvent.KEYCODE_HEADSETHOOK))
    }

    @Test
    fun `while it rings the keys belong to the ring, once answered to the call volume`() {
        assertEquals(AudioManager.STREAM_RING, CallKeys.volumeStream(ringing))
        assertEquals(AudioManager.STREAM_VOICE_CALL, CallKeys.volumeStream(answered))
        assertEquals(AudioManager.STREAM_VOICE_CALL, CallKeys.volumeStream(connected))
    }

    @Test
    fun `an outgoing call, ringing at the far end or not, uses the call volume`() {
        val outgoing = ringing.copy(direction = CallDirection.OUTGOING, phase = CallPhase.RemoteRinging)
        assertEquals(AudioManager.STREAM_VOICE_CALL, CallKeys.volumeStream(outgoing))
        assertEquals(AudioManager.STREAM_VOICE_CALL, CallKeys.volumeStream(outgoing.copy(phase = CallPhase.Dialing)))
        assertFalse(CallKeys.keepsScreenOn(outgoing))
    }

    @Test
    fun `an ended call or no call leaves the keys to the system`() {
        val ended = CallReducer.reduce(connected, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, nowMillis = 2))
        assertEquals(AudioManager.USE_DEFAULT_STREAM_TYPE, CallKeys.volumeStream(ended))
        assertEquals(AudioManager.USE_DEFAULT_STREAM_TYPE, CallKeys.volumeStream(null))
    }

    @Test
    fun `the screen stays on only while an incoming call rings`() {
        assertTrue(CallKeys.keepsScreenOn(ringing))
        assertFalse(CallKeys.keepsScreenOn(answered))
        assertFalse(CallKeys.keepsScreenOn(connected))
        assertFalse(CallKeys.keepsScreenOn(null))
    }
}
