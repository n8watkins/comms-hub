package dev.n8builds.commshub.ui.call

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.PowerManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.call.AudioRoute
import dev.n8builds.commshub.call.CallPhase
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The call screen. It opens over the lock screen (from the full-screen intent of the
 * ringing notification) and turns the screen on, without asking the user to unlock:
 * answering a call must not need the PIN.
 */
class CallActivity : ComponentActivity() {

    private val controller get() = (application as CommsHubApp).graph.callController
    private var proximityLock: PowerManager.WakeLock? = null

    private val micThenAnswer = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        // Answer even without the microphone: the user can still hear the caller and
        // the in-call screen shows the call; refusing here would just drop the call.
        controller.answer()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)

        if (controller.state.value == null) {
            finishAndRemoveTask()
            return
        }
        if (savedInstanceState == null) handleAnswerExtra(intent)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                controller.state.collect { call ->
                    updateProximityLock(call)
                    if (call == null) finishAndRemoveTask()
                }
            }
        }

        setContent {
            CommsHubTheme {
                val call by controller.state.collectAsStateWithLifecycle()
                var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
                val active = call?.phase == CallPhase.Active
                LaunchedEffect(active) {
                    while (active) {
                        now = System.currentTimeMillis()
                        delay(TICK_MS)
                    }
                }
                call?.let { current ->
                    CallScreen(
                        call = current,
                        nowMillis = now,
                        onAnswer = ::answerWithMicrophone,
                        onDecline = controller::decline,
                        onHangUp = controller::hangUp,
                        onMute = controller::setMuted,
                        onToggleSpeaker = controller::toggleSpeaker,
                        onSelectEndpoint = controller::selectEndpoint,
                        onDtmf = controller::sendDtmf,
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleAnswerExtra(intent)
    }

    override fun onDestroy() {
        releaseProximityLock()
        super.onDestroy()
    }

    private fun handleAnswerExtra(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_ANSWER, false) == true) answerWithMicrophone()
    }

    private fun answerWithMicrophone() {
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) controller.answer() else micThenAnswer.launch(Manifest.permission.RECORD_AUDIO)
    }

    /** Turns the screen off against the cheek while the call plays through the earpiece. */
    private fun updateProximityLock(call: CallSession?) {
        val onEarpiece = call != null && !call.isRinging && !call.isEnded &&
            (call.currentEndpoint == null || call.currentEndpoint.route == AudioRoute.EARPIECE)
        if (onEarpiece) acquireProximityLock() else releaseProximityLock()
    }

    private fun acquireProximityLock() {
        if (proximityLock?.isHeld == true) return
        val power = getSystemService(PowerManager::class.java)
        if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
        proximityLock = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "CommsHub:proximity").also {
            it.setReferenceCounted(false)
            it.acquire(MAX_CALL_MS)
        }
    }

    private fun releaseProximityLock() {
        proximityLock?.let { if (it.isHeld) it.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY) }
        proximityLock = null
    }

    companion object {
        const val EXTRA_ANSWER = "dev.n8builds.commshub.extra.ANSWER"
        private const val TICK_MS = 1_000L
        private const val MAX_CALL_MS = 4 * 60 * 60 * 1000L
    }
}
