package dev.n8builds.commshub.ui.history

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import androidx.core.net.toUri
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.IOException

enum class PlaybackPhase { PREPARING, PAUSED, PLAYING, FAILED }

data class PlayerState(
    val phase: PlaybackPhase = PlaybackPhase.PREPARING,
    val positionMs: Long = 0,
    val durationMs: Long = 0,
    /** True while the sound is sent to the earpiece instead of the speaker (or headphones). */
    val earpiece: Boolean = false,
    /** True on a phone that has an earpiece to switch to. */
    val earpieceAvailable: Boolean = false,
)

/**
 * Plays one recording of the call history, streamed from the server with the app's session.
 * Nothing is saved to disk. It belongs to the open detail screen: [release] frees the player
 * and gives the audio focus back, and the screen calls it when it closes.
 *
 * Create and use it on the main thread only.
 */
class CallAudioPlayer(
    context: Context,
    url: String,
    headers: Map<String, String>,
) {
    private val audio = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener { change ->
            // Another app, or a ringing call, took the audio: stop talking over it.
            if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) pause()
        }
        .build()
    private val earpieceDevice: AudioDeviceInfo? =
        audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }

    private val _state = MutableStateFlow(PlayerState(earpieceAvailable = earpieceDevice != null))
    val state: StateFlow<PlayerState> = _state.asStateFlow()

    private var player: MediaPlayer? = MediaPlayer()
    private var prepared = false

    init {
        val mp = player!!
        try {
            mp.setAudioAttributes(attributes)
            mp.setDataSource(context.applicationContext, url.toUri(), headers)
            mp.setOnPreparedListener {
                prepared = true
                _state.value = _state.value.copy(phase = PlaybackPhase.PAUSED, durationMs = it.duration.toLong().coerceAtLeast(0))
            }
            mp.setOnCompletionListener {
                abandonFocus()
                _state.value = _state.value.copy(phase = PlaybackPhase.PAUSED, positionMs = 0)
                it.seekTo(0)
            }
            mp.setOnErrorListener { _, _, _ ->
                abandonFocus()
                prepared = false
                _state.value = _state.value.copy(phase = PlaybackPhase.FAILED)
                true
            }
            mp.prepareAsync()
        } catch (_: IOException) {
            fail()
        } catch (_: IllegalArgumentException) {
            fail()
        } catch (_: IllegalStateException) {
            fail()
        } catch (_: SecurityException) {
            fail()
        }
    }

    fun play() {
        val mp = player ?: return
        if (!prepared || _state.value.phase == PlaybackPhase.PLAYING) return
        if (audio.requestAudioFocus(focusRequest) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return
        mp.start()
        _state.value = _state.value.copy(phase = PlaybackPhase.PLAYING)
    }

    fun pause() {
        val mp = player ?: return
        if (prepared && mp.isPlaying) mp.pause()
        abandonFocus()
        if (_state.value.phase == PlaybackPhase.PLAYING) {
            _state.value = _state.value.copy(phase = PlaybackPhase.PAUSED, positionMs = position(mp))
        }
    }

    fun seekTo(positionMs: Long) {
        val mp = player ?: return
        if (!prepared) return
        val target = positionMs.coerceIn(0, _state.value.durationMs)
        mp.seekTo(target.toInt())
        _state.value = _state.value.copy(positionMs = target)
    }

    /** Switches between the speaker (or headphones) and the earpiece. */
    fun toggleEarpiece() {
        val mp = player ?: return
        val device = earpieceDevice ?: return
        val toEarpiece = !_state.value.earpiece
        mp.setPreferredDevice(if (toEarpiece) device else null)
        _state.value = _state.value.copy(earpiece = toEarpiece)
    }

    /** Reads the playing position; the screen calls it while it shows a moving seek bar. */
    fun refreshPosition() {
        val mp = player ?: return
        if (prepared && _state.value.phase == PlaybackPhase.PLAYING) _state.value = _state.value.copy(positionMs = position(mp))
    }

    fun release() {
        abandonFocus()
        player?.release()
        player = null
        prepared = false
    }

    private fun position(mp: MediaPlayer): Long = try {
        mp.currentPosition.toLong().coerceAtLeast(0)
    } catch (_: IllegalStateException) {
        _state.value.positionMs
    }

    private fun abandonFocus() {
        audio.abandonAudioFocusRequest(focusRequest)
    }

    private fun fail() {
        _state.value = _state.value.copy(phase = PlaybackPhase.FAILED)
    }
}
