package dev.n8builds.commshub.call

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Records what the ringer asked the phone to do. */
class FakeRingOutputs(var soundWorks: Boolean = true) : RingOutputs {
    val events = mutableListOf<String>()
    var soundPlaying = false
        private set
    var vibrating = false
        private set

    override fun startSound(): Boolean {
        events += "sound on"
        soundPlaying = soundWorks
        return soundWorks
    }

    override fun stopSound() {
        events += "sound off"
        soundPlaying = false
    }

    override fun startVibration() {
        events += "vibrate on"
        vibrating = true
    }

    override fun stopVibration() {
        events += "vibrate off"
        vibrating = false
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class RingingControllerTest {

    private val ringAndVibrate = RingDecision(sound = true, vibrate = true)

    private fun ringing(id: String = "a") = CallSession(
        localId = id,
        direction = CallDirection.INCOMING,
        remoteNumber = "+15555550100",
        remoteName = null,
        phase = CallPhase.Ringing,
    )

    private fun controller(
        scope: CoroutineScope,
        outputs: FakeRingOutputs,
        decision: () -> RingDecision = { ringAndVibrate },
    ) = RingingController(outputs, decision, scope, maxRingMillis = 60_000)

    @Test
    fun `an incoming call rings with sound and vibration, and answering stops both at once`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)

        ringer.onCall(ringing())
        assertEquals(listOf("sound on", "vibrate on"), outputs.events)
        assertEquals(ringAndVibrate, ringer.playing.value)

        ringer.onCall(ringing().copy(phase = CallPhase.Connecting))
        assertEquals(listOf("sound on", "vibrate on", "sound off", "vibrate off"), outputs.events)
        assertNull(ringer.playing.value)
    }

    @Test
    fun `answered on another path (a headset, a car kit) stops ringing like an answer here`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        val call = ringing()
        ringer.onCall(call)

        // Telecom's onAnswer goes through the controller, which moves the call to Connecting.
        ringer.onCall(CallReducer.reduce(call, CallEvent.AnswerRequested))

        assertEquals(false, outputs.soundPlaying)
        assertEquals(false, outputs.vibrating)
    }

    @Test
    fun `answered elsewhere, declined, missed and failed calls all stop the ringing`() = runTest {
        for (reason in listOf(EndReason.ANSWERED_ELSEWHERE, EndReason.DECLINED, EndReason.HUNG_UP_REMOTE, EndReason.FAILED)) {
            val outputs = FakeRingOutputs()
            val ringer = controller(backgroundScope, outputs)
            val call = ringing()
            ringer.onCall(call)

            ringer.onCall(CallReducer.reduce(call, CallEvent.Ended(reason, nowMillis = 1)))

            assertEquals("after $reason", false, outputs.soundPlaying)
            assertEquals("after $reason", false, outputs.vibrating)
        }
    }

    @Test
    fun `the caller hanging up while it rings stops the ringing, and the cleared call does not restart it`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        val call = ringing()
        ringer.onCall(call)

        val missed = CallReducer.reduce(call, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, nowMillis = 1))
        ringer.onCall(missed)
        ringer.onCall(CallReducer.reduce(missed, CallEvent.Cleared))

        assertEquals(listOf("sound on", "vibrate on", "sound off", "vibrate off"), outputs.events)
    }

    @Test
    fun `updates to the same ringing call (audio routes, a joining push) do not restart the ringtone`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        val call = ringing()
        ringer.onCall(call)

        ringer.onCall(call.copy(pushCallId = "push-1", availableEndpoints = listOf(AudioEndpoint("1", "Phone", AudioRoute.EARPIECE))))
        ringer.onCall(call.copy(telnyxCallId = "telnyx-1"))

        assertEquals(listOf("sound on", "vibrate on"), outputs.events)
    }

    @Test
    fun `outgoing calls never ring here`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)

        ringer.onCall(ringing().copy(direction = CallDirection.OUTGOING, phase = CallPhase.RemoteRinging))
        ringer.onCall(ringing().copy(direction = CallDirection.OUTGOING, phase = CallPhase.Dialing))

        assertEquals(emptyList<String>(), outputs.events)
    }

    @Test
    fun `vibrate mode only vibrates, silent mode and Do Not Disturb stay quiet`() = runTest {
        val vibrateOnly = FakeRingOutputs()
        controller(backgroundScope, vibrateOnly) { RingDecision(sound = false, vibrate = true) }.onCall(ringing())
        assertEquals(listOf("vibrate on"), vibrateOnly.events)

        val quiet = FakeRingOutputs()
        val ringer = controller(backgroundScope, quiet) { RingDecision.QUIET }
        ringer.onCall(ringing())
        ringer.onCall(null)
        assertEquals(emptyList<String>(), quiet.events)
    }

    @Test
    fun `a ringtone that cannot play still vibrates, and stopping does not stop a sound that never started`() = runTest {
        val outputs = FakeRingOutputs(soundWorks = false)
        val ringer = controller(backgroundScope, outputs)

        ringer.onCall(ringing())
        ringer.onCall(null)

        assertEquals(listOf("sound on", "vibrate on", "vibrate off"), outputs.events)
    }

    @Test
    fun `a volume key silences this call only`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.onCall(ringing("a"))

        ringer.silence()
        assertEquals(false, outputs.soundPlaying)
        ringer.onCall(ringing("a"))
        assertEquals(false, outputs.soundPlaying)

        ringer.onCall(null)
        ringer.onCall(ringing("b"))
        assertEquals(true, outputs.soundPlaying)
    }

    @Test
    fun `silencing stops the sound and the vibration at once and keeps the call ringing`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.onCall(ringing("a"))

        assertEquals(true, ringer.silence())

        assertEquals(listOf("sound on", "vibrate on", "sound off", "vibrate off"), outputs.events)
        assertNull(ringer.playing.value)
        assertTrue(ringer.isSilenced)
    }

    @Test
    fun `silencing twice (a volume key, then the power button) changes nothing more`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.onCall(ringing("a"))

        ringer.silence()
        assertEquals(true, ringer.silence())
        ringer.silence()

        assertEquals(listOf("sound on", "vibrate on", "sound off", "vibrate off"), outputs.events)
    }

    @Test
    fun `a silenced call stays quiet when the ringer switch changes, and through the safety stop`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.onCall(ringing("a"))
        ringer.silence()

        ringer.onRingerSettingsChanged()
        advanceTimeBy(61_000)
        runCurrent()

        assertEquals(listOf("sound on", "vibrate on", "sound off", "vibrate off"), outputs.events)
    }

    @Test
    fun `the silence resets, so the next call rings again with sound and vibration`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        val first = ringing("a")
        ringer.onCall(first)
        ringer.silence()

        // The silenced call is answered, then ends and is cleared; a new call arrives.
        val answered = CallReducer.reduce(first, CallEvent.AnswerRequested)
        ringer.onCall(answered)
        ringer.onCall(CallReducer.reduce(answered, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, nowMillis = 1)))
        ringer.onCall(null)
        assertFalse(ringer.isSilenced)

        ringer.onCall(ringing("b"))
        assertEquals(true, outputs.soundPlaying)
        assertEquals(true, outputs.vibrating)
        assertFalse(ringer.isSilenced)
    }

    @Test
    fun `a call replaced while silenced rings for the new call`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.onCall(ringing("a"))
        ringer.silence()

        ringer.onCall(ringing("b"))

        assertEquals(true, outputs.soundPlaying)
        assertFalse(ringer.isSilenced)
    }

    @Test
    fun `silencing does nothing to an outgoing call, a connected call, or no call`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)

        assertFalse(ringer.silence())

        ringer.onCall(ringing().copy(direction = CallDirection.OUTGOING, phase = CallPhase.RemoteRinging))
        assertFalse(ringer.silence())

        val connected = CallReducer.reduce(
            CallReducer.reduce(ringing("c"), CallEvent.AnswerRequested),
            CallEvent.MediaActive(nowMillis = 1),
        )
        ringer.onCall(connected)
        assertFalse(ringer.silence())
        assertFalse(ringer.isSilenced)

        assertEquals(emptyList<String>(), outputs.events)
    }

    @Test
    fun `a call that rings quietly (silent mode) can still be silenced, and answering it starts nothing`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs) { RingDecision.QUIET }
        val call = ringing()
        ringer.onCall(call)

        assertEquals(true, ringer.silence())
        ringer.onCall(CallReducer.reduce(call, CallEvent.AnswerRequested))

        assertEquals(emptyList<String>(), outputs.events)
    }

    @Test
    fun `the test ring can be silenced, and the next test rings again`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.startTest()

        assertEquals(true, ringer.silence())
        assertEquals(false, outputs.soundPlaying)
        ringer.stopTest()

        ringer.startTest()
        assertEquals(true, outputs.soundPlaying)
    }

    @Test
    fun `switching the phone to vibrate while it rings stops the sound and keeps vibrating`() = runTest {
        val outputs = FakeRingOutputs()
        var decision = ringAndVibrate
        val ringer = controller(backgroundScope, outputs) { decision }
        ringer.onCall(ringing())

        decision = RingDecision(sound = false, vibrate = true)
        ringer.onRingerSettingsChanged()

        assertEquals(false, outputs.soundPlaying)
        assertEquals(true, outputs.vibrating)
    }

    @Test
    fun `a call left ringing by mistake goes quiet after the safety limit`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)
        ringer.onCall(ringing())

        advanceTimeBy(59_000)
        runCurrent()
        assertEquals(true, outputs.soundPlaying)
        advanceTimeBy(2_000)
        runCurrent()
        assertEquals(false, outputs.soundPlaying)
        assertEquals(false, outputs.vibrating)
    }

    @Test
    fun `the test ring rings, a real call takes over, and stopping the test leaves the real call ringing`() = runTest {
        val outputs = FakeRingOutputs()
        val ringer = controller(backgroundScope, outputs)

        ringer.startTest()
        assertEquals(true, outputs.soundPlaying)

        ringer.onCall(ringing())
        ringer.stopTest()
        assertEquals(true, outputs.soundPlaying)
        assertEquals(listOf("sound on", "vibrate on", "sound off", "vibrate off", "sound on", "vibrate on"), outputs.events)

        ringer.release()
        assertEquals(false, outputs.soundPlaying)
        assertEquals(false, outputs.vibrating)
    }
}
