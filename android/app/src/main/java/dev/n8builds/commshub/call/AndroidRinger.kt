package dev.n8builds.commshub.call

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Log
import androidx.core.content.ContextCompat
import dev.n8builds.commshub.data.RingtoneSetting
import java.io.FileNotFoundException

/**
 * The ringtone chosen in Settings, and the one that will actually play.
 *
 * A chosen ringtone can disappear (the sound file was deleted, a ringtone app was removed); then the
 * phone's default ringtone plays, and Settings shows the default.
 */
class RingtoneChoice(private val context: Context, private val setting: RingtoneSetting) {

    /** The stored choice; null for the phone's default ringtone. */
    val chosen: Uri? get() = setting.uri?.let(Uri::parse)

    /** The ringtone to play now: the choice when it can still be opened, otherwise the phone's default. */
    fun playable(): Uri = chosen?.takeIf(::canOpen) ?: DEFAULT

    /** Stores what the system ringtone picker returned. The default (or nothing) is stored as "default". */
    fun choose(picked: Uri?) {
        setting.uri = picked?.takeIf { it != DEFAULT }?.toString()
    }

    /** The name to show in Settings. Reads the media database, so call it off the main thread. */
    fun title(): String? = try {
        RingtoneManager.getRingtone(context, playable())?.getTitle(context)
    } catch (e: RuntimeException) {
        Log.w(TAG, "Could not read the ringtone's name", e)
        null
    }

    /** Whether the system ringtone picker should show the stored choice, or "Default". */
    fun pickerSelection(): Uri = chosen?.takeIf(::canOpen) ?: DEFAULT

    private fun canOpen(uri: Uri): Boolean = try {
        context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { true } ?: false
    } catch (e: FileNotFoundException) {
        false
    } catch (e: IllegalArgumentException) {
        false
    } catch (e: SecurityException) {
        // A ringtone this app may not read itself (for example one in the owner's own music):
        // Android's ringtone player reads it on the app's behalf, so it still plays.
        true
    }

    companion object {
        private const val TAG = "RingtoneChoice"
        val DEFAULT: Uri = Settings.System.DEFAULT_RINGTONE_URI
    }
}

/**
 * Plays the ringtone and the vibration on the phone.
 *
 * The ringtone plays through [Ringtone] with ringtone audio attributes, so it uses the ring volume and
 * the phone's ringtone routing (a connected headset does not take it), and Android's own ringtone
 * player reads files this app may not. The vibration uses the ringtone vibration usage, so the
 * phone's ring vibration strength applies, and Android lets it run while the app is in the background.
 * Neither takes audio focus or changes the audio mode.
 */
class AndroidRingOutputs(private val context: Context, private val choice: RingtoneChoice) : RingOutputs {

    private var ringtone: Ringtone? = null

    private val vibrator: Vibrator? by lazy {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Vibrator::class.java)
        }
    }

    override fun startSound(): Boolean {
        stopSound()
        for (uri in listOf(choice.playable(), RingtoneChoice.DEFAULT).distinct()) {
            val player = try {
                RingtoneManager.getRingtone(context, uri)
            } catch (e: RuntimeException) {
                Log.w(TAG, "Could not open the ringtone", e)
                null
            } ?: continue
            try {
                player.audioAttributes = RING_ATTRIBUTES
                player.isLooping = true
                player.play()
                ringtone = player
                return true
            } catch (e: RuntimeException) {
                Log.w(TAG, "Could not play the ringtone", e)
                player.stop()
            }
        }
        return false
    }

    override fun stopSound() {
        ringtone?.stop()
        ringtone = null
    }

    override fun startVibration() {
        val vibrator = vibrator?.takeIf { it.hasVibrator() } ?: return
        val effect = VibrationEffect.createWaveform(VIBRATION_PATTERN, VIBRATION_REPEAT_FROM)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_RINGTONE))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(effect, RING_ATTRIBUTES)
        }
    }

    override fun stopVibration() {
        vibrator?.cancel()
    }

    private companion object {
        const val TAG = "AndroidRingOutputs"

        /** One second on, one second off, like the system phone app. */
        val VIBRATION_PATTERN = longArrayOf(0, 1_000, 1_000)
        const val VIBRATION_REPEAT_FROM = 1

        val RING_ATTRIBUTES: AudioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
    }
}

/**
 * Reads the phone's ringer switch, Do Not Disturb and "vibrate while ringing", and tells the ringer
 * when they change while it rings.
 */
class AndroidRingEnvironment(private val context: Context) {

    private val audio = context.getSystemService(AudioManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)

    fun decide(): RingDecision = RingPolicy.decide(
        ringerMode = when (audio.ringerMode) {
            AudioManager.RINGER_MODE_SILENT -> RingerMode.SILENT
            AudioManager.RINGER_MODE_VIBRATE -> RingerMode.VIBRATE
            else -> RingerMode.NORMAL
        },
        interruptions = interruptions(),
        // Unset on some phones; the system phone app then vibrates, so this does too.
        vibrateWhileRinging = Settings.System.getInt(context.contentResolver, Settings.System.VIBRATE_WHEN_RINGING, 1) != 0,
    )

    private fun interruptions(): CallInterruptions = when (notifications.currentInterruptionFilter) {
        NotificationManager.INTERRUPTION_FILTER_ALL, NotificationManager.INTERRUPTION_FILTER_UNKNOWN -> CallInterruptions.ALL
        NotificationManager.INTERRUPTION_FILTER_PRIORITY -> {
            val policy = try {
                notifications.notificationPolicy
            } catch (e: SecurityException) {
                null
            }
            val callsAllowed = policy != null &&
                (policy.priorityCategories and NotificationManager.Policy.PRIORITY_CATEGORY_CALLS) != 0 &&
                policy.priorityCallSenders == NotificationManager.Policy.PRIORITY_SENDERS_ANY
            if (callsAllowed) CallInterruptions.CALLS_FROM_ANYONE else CallInterruptions.SOME_OR_NONE
        }
        else -> CallInterruptions.SOME_OR_NONE
    }

    /** Calls [onChange] whenever the ringer switch or Do Not Disturb changes, for the life of the process. */
    fun watch(onChange: () -> Unit) {
        val filter = IntentFilter().apply {
            addAction(AudioManager.RINGER_MODE_CHANGED_ACTION)
            addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED)
        }
        ContextCompat.registerReceiver(
            context,
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) = onChange()
            },
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    /**
     * Calls [onScreenOff] whenever the screen goes off, for the life of the process, so the power button
     * silences a ringing call ([RingingController.silence]) in every place it shows: the call screen, the
     * call screen over the lock screen, and the banner over another app.
     *
     * The app cannot see the power key itself: Android keeps it, and for a ringing call it only asks
     * Telecom to silence the ringer, which reaches nothing in an app that rings by itself (Telecom logs
     * "silence() request on a call without a connection service"). The screen going off is what the app
     * can see. While the call screen shows a ringing call it keeps the screen on, so there the screen only
     * goes off for the power button (or a cover); Android sends this broadcast only to receivers
     * registered at run time.
     */
    fun watchScreenOff(onScreenOff: () -> Unit) {
        ContextCompat.registerReceiver(
            context,
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (intent.action == Intent.ACTION_SCREEN_OFF) onScreenOff()
                }
            },
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }
}

/**
 * Gives back the audio state the Telnyx SDK takes for this app.
 *
 * Telnyx SDK 3.8.3 (`TelnyxClient.playRingtone`, run for every incoming invite before the app hears of
 * it) sets the audio mode to `MODE_RINGTONE` and turns the speakerphone on, even with no ringtone
 * configured; and every hang-up, decline or answer (`stopMediaPlayer`) sets `MODE_IN_COMMUNICATION`,
 * which nothing resets after the call. While the app stays running (the background connection), the
 * phone would then count as "in a call": Android plays notification sounds as a short in-call beep and
 * skips their vibration, for every app. This releases the app's own audio mode request and its
 * speakerphone request; Android Telecom keeps its own for a call in progress.
 */
class AppAudioMode(context: Context) {

    private val audio = context.getSystemService(AudioManager::class.java)

    fun release() {
        try {
            if (audio.mode != AudioManager.MODE_NORMAL) audio.mode = AudioManager.MODE_NORMAL
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                audio.clearCommunicationDevice()
            } else {
                @Suppress("DEPRECATION")
                if (audio.isSpeakerphoneOn) audio.isSpeakerphoneOn = false
            }
        } catch (e: RuntimeException) {
            Log.w(TAG, "Could not release the audio mode", e)
        }
    }

    private companion object {
        const val TAG = "AppAudioMode"
    }
}
