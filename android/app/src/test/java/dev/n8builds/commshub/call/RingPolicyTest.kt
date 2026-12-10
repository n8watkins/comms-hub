package dev.n8builds.commshub.call

import org.junit.Assert.assertEquals
import org.junit.Test

class RingPolicyTest {

    @Test
    fun `ringer on rings, and vibrates when the phone vibrates while ringing`() {
        assertEquals(
            RingDecision(sound = true, vibrate = true),
            RingPolicy.decide(RingerMode.NORMAL, CallInterruptions.ALL, vibrateWhileRinging = true),
        )
        assertEquals(
            RingDecision(sound = true, vibrate = false),
            RingPolicy.decide(RingerMode.NORMAL, CallInterruptions.ALL, vibrateWhileRinging = false),
        )
    }

    @Test
    fun `vibrate mode vibrates only, whatever the vibrate-while-ringing setting`() {
        for (vibrateWhileRinging in listOf(true, false)) {
            assertEquals(
                RingDecision(sound = false, vibrate = true),
                RingPolicy.decide(RingerMode.VIBRATE, CallInterruptions.ALL, vibrateWhileRinging),
            )
        }
    }

    @Test
    fun `silent mode is quiet`() {
        assertEquals(RingDecision.QUIET, RingPolicy.decide(RingerMode.SILENT, CallInterruptions.ALL, vibrateWhileRinging = true))
    }

    @Test
    fun `Do Not Disturb is quiet unless it lets calls from anyone through`() {
        for (mode in RingerMode.entries) {
            assertEquals(RingDecision.QUIET, RingPolicy.decide(mode, CallInterruptions.SOME_OR_NONE, vibrateWhileRinging = true))
        }
        assertEquals(
            RingDecision(sound = true, vibrate = true),
            RingPolicy.decide(RingerMode.NORMAL, CallInterruptions.CALLS_FROM_ANYONE, vibrateWhileRinging = true),
        )
        assertEquals(
            RingDecision(sound = false, vibrate = true),
            RingPolicy.decide(RingerMode.VIBRATE, CallInterruptions.CALLS_FROM_ANYONE, vibrateWhileRinging = true),
        )
    }
}
