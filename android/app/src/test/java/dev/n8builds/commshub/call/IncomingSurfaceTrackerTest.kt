package dev.n8builds.commshub.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The surface follows the one ringing incoming call, and the call screen's comings and goings. */
class IncomingSurfaceTrackerTest {

    private var conditions = SurfaceConditions(
        appOnScreen = false,
        interactive = true,
        locked = false,
        callNotificationCanShow = true,
        fullScreenAllowed = true,
    )
    private val tracker = IncomingSurfaceTracker { conditions }

    private fun incoming(id: String, phase: CallPhase = CallPhase.Ringing) =
        CallSession(localId = id, direction = CallDirection.INCOMING, remoteNumber = "+15555550123", remoteName = null, phase = phase)

    private fun outgoing(id: String, phase: CallPhase) =
        CallSession(localId = id, direction = CallDirection.OUTGOING, remoteNumber = "+15555550123", remoteName = null, phase = phase)

    private fun ring(id: String): IncomingSurface = tracker.onRingingStarted(id).also { tracker.onCall(incoming(id)) }

    @Test
    fun `a call arriving with the app on screen opens the call screen, and the screen keeps it quiet`() {
        conditions = conditions.copy(appOnScreen = true)
        assertEquals(IncomingSurface.CALL_SCREEN, ring("a"))
        tracker.onCallScreenVisible(true)
        assertEquals(IncomingSurface.CALL_SCREEN, tracker.surface.value)
    }

    @Test
    fun `leaving the call screen while it rings shows the banner, and the app does not reopen the screen`() {
        conditions = conditions.copy(appOnScreen = true)
        ring("a")
        tracker.onCallScreenVisible(true)
        // Back to the app's main screen: the app is still on screen, but the call screen was left.
        tracker.onCallScreenVisible(false)
        assertEquals(IncomingSurface.HEADS_UP, tracker.surface.value)
        // Home: same.
        conditions = conditions.copy(appOnScreen = false)
        tracker.onCallScreenVisible(false)
        assertEquals(IncomingSurface.HEADS_UP, tracker.surface.value)
        // Back on the call screen through the banner: quiet again.
        tracker.onCallScreenVisible(true)
        assertEquals(IncomingSurface.CALL_SCREEN, tracker.surface.value)
    }

    @Test
    fun `a locked phone rings full screen, and the opened call screen then keeps the notification quiet`() {
        conditions = conditions.copy(interactive = false, locked = true)
        assertEquals(IncomingSurface.FULL_SCREEN, ring("a"))
        conditions = conditions.copy(interactive = true, appOnScreen = true)
        tracker.onCallScreenVisible(true)
        assertEquals(IncomingSurface.CALL_SCREEN, tracker.surface.value)
        // The power button: the screen goes off on the call screen.
        conditions = conditions.copy(interactive = false, appOnScreen = false)
        tracker.onCallScreenVisible(false)
        assertEquals(IncomingSurface.FULL_SCREEN, tracker.surface.value)
    }

    @Test
    fun `the phone in use elsewhere gets the banner only`() {
        assertEquals(IncomingSurface.HEADS_UP, ring("a"))
    }

    @Test
    fun `a call screen that could not open falls back to the banner`() {
        conditions = conditions.copy(appOnScreen = true)
        assertEquals(IncomingSurface.CALL_SCREEN, ring("a"))
        tracker.onCallScreenNotOpened()
        assertEquals(IncomingSurface.HEADS_UP, tracker.surface.value)
    }

    @Test
    fun `no notification and the app not on screen - nothing can show it`() {
        conditions = conditions.copy(callNotificationCanShow = false)
        assertEquals(IncomingSurface.NONE, ring("a"))
        conditions = conditions.copy(callNotificationCanShow = false, locked = true)
        assertEquals(IncomingSurface.NONE, ring("b"))
    }

    @Test
    fun `no full-screen permission on a locked phone - the banner`() {
        conditions = conditions.copy(locked = true, fullScreenAllowed = false)
        assertEquals(IncomingSurface.HEADS_UP, ring("a"))
    }

    @Test
    fun `answering, declining or the call ending clears the surface`() {
        ring("a")
        tracker.onCall(incoming("a", CallPhase.Connecting))
        assertNull(tracker.surface.value)

        ring("b")
        tracker.onCall(incoming("b", CallPhase.Ended(EndReason.DECLINED)))
        assertNull(tracker.surface.value)

        ring("c")
        tracker.onCall(null)
        assertNull(tracker.surface.value)
    }

    @Test
    fun `outgoing calls never get a surface, and the call screen showing for them changes nothing`() {
        conditions = conditions.copy(appOnScreen = true)
        for (phase in listOf(CallPhase.Dialing, CallPhase.RemoteRinging, CallPhase.Connecting, CallPhase.Active)) {
            tracker.onCall(outgoing("o", phase))
            tracker.onCallScreenVisible(true)
            tracker.onCallScreenVisible(false)
            assertNull(phase.toString(), tracker.surface.value)
        }
    }

    @Test
    fun `a second call turned away while one is up does not disturb the first one's surface`() {
        // The first call is answered and on the call screen.
        conditions = conditions.copy(appOnScreen = true)
        ring("a")
        tracker.onCallScreenVisible(true)
        tracker.onCall(incoming("a", CallPhase.Active))
        assertNull(tracker.surface.value)
        // CallController turns the second invite away without starting it ringing: the state stays on call a.
        tracker.onCall(incoming("a", CallPhase.Active))
        assertNull(tracker.surface.value)
    }

    @Test
    fun `a second ringing call while the first still rings keeps the first call's surface`() {
        ring("a")
        // CallController ends the second invite straight away; only the first call is in the state.
        tracker.onCall(incoming("a"))
        assertEquals(IncomingSurface.HEADS_UP, tracker.surface.value)
    }

    @Test
    fun `a new call starts fresh after the owner left the last call's screen`() {
        conditions = conditions.copy(appOnScreen = true)
        ring("a")
        tracker.onCallScreenVisible(true)
        tracker.onCallScreenVisible(false)
        tracker.onCall(incoming("a", CallPhase.Ended(EndReason.MISSED)))
        assertEquals(IncomingSurface.CALL_SCREEN, ring("b"))
    }

    @Test
    fun `the call screen showing the last call's end when a new call arrives keeps showing it`() {
        ring("a")
        tracker.onCallScreenVisible(true)
        tracker.onCall(incoming("a", CallPhase.Ended(EndReason.HUNG_UP_REMOTE)))
        conditions = conditions.copy(appOnScreen = true)
        assertEquals(IncomingSurface.CALL_SCREEN, ring("b"))
    }
}
