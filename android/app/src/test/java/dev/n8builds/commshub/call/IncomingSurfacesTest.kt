package dev.n8builds.commshub.call

import dev.n8builds.commshub.call.IncomingSurface.CALL_SCREEN
import dev.n8builds.commshub.call.IncomingSurface.FULL_SCREEN
import dev.n8builds.commshub.call.IncomingSurface.HEADS_UP
import dev.n8builds.commshub.call.IncomingSurface.NONE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where a ringing call shows: exactly one Answer on screen, like the system phone app. */
class IncomingSurfacesTest {

    private fun conditions(
        appOnScreen: Boolean = false,
        interactive: Boolean = true,
        locked: Boolean = false,
        notificationCanShow: Boolean = true,
        fullScreenAllowed: Boolean = true,
    ) = SurfaceConditions(appOnScreen, interactive, locked, notificationCanShow, fullScreenAllowed)

    private fun choose(screen: CallScreenState = CallScreenState.NOT_OPENED, c: SurfaceConditions) =
        IncomingSurfaces.choose(screen, c)

    // The owner's three cases.

    @Test
    fun `Comms Hub on screen - the call screen only, with a quiet notification`() {
        val surface = choose(c = conditions(appOnScreen = true))
        assertEquals(CALL_SCREEN, surface)
        assertTrue(IncomingSurfaces.isQuiet(surface))
    }

    @Test
    fun `phone in use in another app or on the home screen - the banner only, no takeover`() {
        val surface = choose(c = conditions(appOnScreen = false))
        assertEquals(HEADS_UP, surface)
        assertFalse(IncomingSurfaces.isQuiet(surface))
    }

    @Test
    fun `phone locked or screen off - the full-screen call screen`() {
        assertEquals(FULL_SCREEN, choose(c = conditions(locked = true)))
        assertEquals(FULL_SCREEN, choose(c = conditions(interactive = false)))
        assertEquals(FULL_SCREEN, choose(c = conditions(interactive = false, locked = true)))
        // A started screen of the app cannot be seen while locked or with the screen off.
        assertEquals(FULL_SCREEN, choose(c = conditions(appOnScreen = true, locked = true)))
        assertEquals(FULL_SCREEN, choose(c = conditions(appOnScreen = true, interactive = false)))
    }

    // Fallbacks.

    @Test
    fun `no full-screen permission - a banner, which Android keeps on the lock screen too`() {
        assertEquals(HEADS_UP, choose(c = conditions(locked = true, fullScreenAllowed = false)))
        assertEquals(HEADS_UP, choose(c = conditions(interactive = false, fullScreenAllowed = false)))
        assertEquals(HEADS_UP, choose(c = conditions(fullScreenAllowed = false)))
        // The app's own call screen needs no full-screen permission.
        assertEquals(CALL_SCREEN, choose(c = conditions(appOnScreen = true, fullScreenAllowed = false)))
    }

    @Test
    fun `no notification - the call is turned away unless the app is on screen`() {
        assertEquals(NONE, choose(c = conditions(notificationCanShow = false)))
        assertEquals(NONE, choose(c = conditions(notificationCanShow = false, locked = true)))
        assertEquals(NONE, choose(c = conditions(notificationCanShow = false, interactive = false)))
        assertEquals(CALL_SCREEN, choose(c = conditions(appOnScreen = true, notificationCanShow = false)))
    }

    // The call screen while it rings.

    @Test
    fun `while the call screen shows, the notification stays quiet whatever else is true`() {
        allConditions().forEach { c -> assertEquals(c.toString(), CALL_SCREEN, choose(CallScreenState.SHOWING, c)) }
    }

    @Test
    fun `leaving the call screen while the phone is in use brings the banner back, also inside the app`() {
        val left = choose(CallScreenState.LEFT, conditions(appOnScreen = true))
        assertEquals(HEADS_UP, left)
        assertTrue(IncomingSurfaces.alertsAgain(previous = CALL_SCREEN, next = left))
        assertEquals(HEADS_UP, choose(CallScreenState.LEFT, conditions(appOnScreen = false)))
    }

    @Test
    fun `the screen going off on the call screen does not alert again, so nothing reopens`() {
        val off = choose(CallScreenState.LEFT, conditions(interactive = false, locked = true))
        assertEquals(FULL_SCREEN, off)
        assertFalse(IncomingSurfaces.alertsAgain(previous = CALL_SCREEN, next = off))
    }

    @Test
    fun `only leaving the call screen alerts again`() {
        val all = IncomingSurface.entries + listOf(null)
        for (previous in all) {
            for (next in IncomingSurface.entries) {
                val expected = previous == CALL_SCREEN && next == HEADS_UP
                assertEquals("$previous -> $next", expected, IncomingSurfaces.alertsAgain(previous, next))
            }
        }
    }

    // Every combination.

    @Test
    fun `every combination gives exactly one surface by the rule`() {
        for (screen in CallScreenState.entries) {
            for (c in allConditions()) {
                val inUse = c.interactive && !c.locked
                val expected = when {
                    screen == CallScreenState.SHOWING -> CALL_SCREEN
                    screen == CallScreenState.NOT_OPENED && c.appOnScreen && inUse -> CALL_SCREEN
                    !c.callNotificationCanShow -> NONE
                    inUse -> HEADS_UP
                    c.fullScreenAllowed -> FULL_SCREEN
                    else -> HEADS_UP
                }
                assertEquals("$screen $c", expected, choose(screen, c))
            }
        }
    }

    @Test
    fun `never takes over the screen while the phone is in use outside the app`() {
        for (c in allConditions()) {
            val inUseElsewhere = c.interactive && !c.locked && !c.appOnScreen
            if (inUseElsewhere) {
                assertTrue(c.toString(), choose(CallScreenState.NOT_OPENED, c) in setOf(HEADS_UP, NONE))
            }
        }
    }

    @Test
    fun `the notification is quiet only for the call screen`() {
        IncomingSurface.entries.forEach { assertEquals(it == CALL_SCREEN, IncomingSurfaces.isQuiet(it)) }
        assertFalse(IncomingSurfaces.isQuiet(null))
    }

    private fun allConditions(): List<SurfaceConditions> {
        val bools = listOf(false, true)
        return bools.flatMap { app ->
            bools.flatMap { interactive ->
                bools.flatMap { locked ->
                    bools.flatMap { notify ->
                        bools.map { fullScreen -> SurfaceConditions(app, interactive, locked, notify, fullScreen) }
                    }
                }
            }
        }
    }
}
