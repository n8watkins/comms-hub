package dev.n8builds.commshub.call

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Where the Settings "Test ring" is. */
sealed interface TestRingState {
    data object Idle : TestRingState

    /** Counting down, so the owner can lock the phone first. */
    data class CountingDown(val secondsLeft: Int) : TestRingState

    data object Ringing : TestRingState
}

/**
 * "Test ring" in Settings: after a short countdown, rings this phone for a few seconds exactly as an
 * incoming call does (the ringtone and vibration from [RingingController], and the incoming call
 * notification with its full-screen call screen), with a made-up caller.
 *
 * It never touches Telnyx, Android Telecom or the call controller, and places no call. A real call
 * stops it at once ([onRealCall]); it does not start while a call is in progress.
 */
class TestRing(
    private val scope: CoroutineScope,
    private val ringing: RingingController,
    /** Shows the incoming-call notification for [call], with its full-screen intent. */
    private val showNotification: (CallSession) -> Unit,
    private val hideNotification: () -> Unit,
    private val callInProgress: () -> Boolean,
    private val callerName: String,
    private val countdownSeconds: Int = COUNTDOWN_SECONDS,
    private val ringMillis: Long = RING_MILLIS,
) {
    private val _state = MutableStateFlow<TestRingState>(TestRingState.Idle)
    val state: StateFlow<TestRingState> = _state.asStateFlow()

    private var job: Job? = null

    /** The made-up call the notification and the call screen show while the test rings. */
    val fakeCall: CallSession
        get() = CallSession(
            localId = RingingController.TEST_KEY,
            direction = CallDirection.INCOMING,
            remoteNumber = null,
            remoteName = callerName,
            phase = CallPhase.Ringing,
        )

    /** Starts the countdown. Returns false when a call is in progress. */
    fun start(): Boolean {
        if (callInProgress()) return false
        job?.cancel()
        job = scope.launch {
            for (left in countdownSeconds downTo 1) {
                _state.value = TestRingState.CountingDown(left)
                delay(SECOND_MILLIS)
            }
            if (callInProgress()) {
                finish()
                return@launch
            }
            _state.value = TestRingState.Ringing
            showNotification(fakeCall)
            ringing.startTest()
            delay(ringMillis)
            finish()
        }
        return true
    }

    /** Stops the countdown or the ringing (Stop in Settings, Answer or Decline on the test call). */
    fun stop() {
        job?.cancel()
        job = null
        finish()
    }

    /** A real call arrived: it rings instead. */
    fun onRealCall() {
        if (_state.value != TestRingState.Idle) stop()
    }

    private fun finish() {
        if (_state.value == TestRingState.Ringing) hideNotification()
        ringing.stopTest()
        _state.value = TestRingState.Idle
    }

    companion object {
        const val COUNTDOWN_SECONDS = 5
        const val RING_MILLIS = 8_000L
        private const val SECOND_MILLIS = 1_000L
    }
}
