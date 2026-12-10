package dev.n8builds.commshub.call

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TestRingTest {

    private class Harness(scope: TestScope, var inCall: Boolean = false) {
        val outputs = FakeRingOutputs()
        val ringer = RingingController(outputs, { RingDecision(sound = true, vibrate = true) }, scope.backgroundScope)
        val shown = mutableListOf<String>()
        val test = TestRing(
            scope = scope.backgroundScope,
            ringing = ringer,
            showNotification = { call -> shown += "show ${call.remoteName}" },
            hideNotification = { shown += "hide" },
            callInProgress = { inCall },
            callerName = "Test caller",
            countdownSeconds = 3,
            ringMillis = 5_000,
        )
    }

    @Test
    fun `counts down, then rings with the notification for a few seconds, then stops by itself`() = runTest {
        val h = Harness(this)

        assertTrue(h.test.start())
        runCurrent()
        assertEquals(TestRingState.CountingDown(3), h.test.state.value)
        assertFalse(h.outputs.soundPlaying)

        advanceTimeBy(3_000)
        runCurrent()
        assertEquals(TestRingState.Ringing, h.test.state.value)
        assertTrue(h.outputs.soundPlaying)
        assertTrue(h.outputs.vibrating)
        assertEquals(listOf("show Test caller"), h.shown)

        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(TestRingState.Idle, h.test.state.value)
        assertFalse(h.outputs.soundPlaying)
        assertFalse(h.outputs.vibrating)
        assertEquals(listOf("show Test caller", "hide"), h.shown)
    }

    @Test
    fun `Stop during the countdown rings nothing`() = runTest {
        val h = Harness(this)
        h.test.start()
        runCurrent()

        h.test.stop()
        advanceTimeBy(10_000)
        runCurrent()

        assertEquals(TestRingState.Idle, h.test.state.value)
        assertEquals(emptyList<String>(), h.outputs.events)
        assertEquals(emptyList<String>(), h.shown)
    }

    @Test
    fun `does not start during a call, and a call arriving in the countdown cancels it`() = runTest {
        val busy = Harness(this, inCall = true)
        assertFalse(busy.test.start())
        assertEquals(TestRingState.Idle, busy.test.state.value)

        val h = Harness(this)
        h.test.start()
        runCurrent()
        h.inCall = true
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(TestRingState.Idle, h.test.state.value)
        assertEquals(emptyList<String>(), h.shown)
    }

    @Test
    fun `a real call while the test rings takes over the ringer and removes the test notification`() = runTest {
        val h = Harness(this)
        h.test.start()
        advanceTimeBy(3_000)
        runCurrent()

        val call = CallSession("real", CallDirection.INCOMING, "+15555550100", null, CallPhase.Ringing)
        h.ringer.onCall(call)
        h.test.onRealCall()

        assertEquals(TestRingState.Idle, h.test.state.value)
        assertEquals(listOf("show Test caller", "hide"), h.shown)
        assertTrue(h.outputs.soundPlaying)
    }

    @Test
    fun `the made-up call is an incoming ringing call with the test caller's name and no number`() = runTest {
        val call = Harness(this).test.fakeCall
        assertTrue(call.isIncoming && call.isRinging)
        assertEquals("Test caller", call.remoteName)
        assertEquals(null, call.remoteNumber)
        assertEquals(RingingController.TEST_KEY, call.localId)
    }
}
