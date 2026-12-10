package dev.n8builds.commshub.ui.home

import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus
import org.junit.Assert.assertEquals
import org.junit.Test

class HomeStatusResolverTest {

    private val byPush = HomeStatus.Ready(ReadyVia.PUSH)

    private fun resolve(
        registration: RegistrationStatus,
        pushConfigured: Boolean = true,
        hasPushToken: Boolean = true,
        notificationsAllowed: Boolean = true,
        backgroundConnection: Boolean = false,
    ) = HomeStatusResolver.resolve(registration, pushConfigured, hasPushToken, notificationsAllowed, backgroundConnection)

    @Test
    fun `opening the app with push ready shows ready while the login runs`() {
        assertEquals(byPush, resolve(RegistrationStatus.Connecting))
        assertEquals(byPush, resolve(RegistrationStatus.Idle))
    }

    @Test
    fun `ready stays ready once the socket is up`() {
        assertEquals(byPush, resolve(RegistrationStatus.Connected))
    }

    @Test
    fun `a failed login after opening shows the failure`() {
        val offline = RegistrationStatus.Offline("Could not reach Telnyx", OfflineKind.SERVER)
        assertEquals(HomeStatus.Offline("Could not reach Telnyx"), resolve(offline))
    }

    @Test
    fun `no push token shows the problem even when the socket is up`() {
        val blocked = HomeStatus.Blocked(RingBlocker.NO_PUSH)
        assertEquals(blocked, resolve(RegistrationStatus.Connected, hasPushToken = false))
        assertEquals(blocked, resolve(RegistrationStatus.Connecting, hasPushToken = false))
    }

    @Test
    fun `a build without push shows the problem`() {
        assertEquals(
            HomeStatus.Blocked(RingBlocker.NO_PUSH),
            resolve(RegistrationStatus.Connected, pushConfigured = false),
        )
    }

    @Test
    fun `notifications off shows the problem`() {
        assertEquals(
            HomeStatus.Blocked(RingBlocker.NOTIFICATIONS_OFF),
            resolve(RegistrationStatus.Connecting, notificationsAllowed = false),
        )
        assertEquals(
            HomeStatus.Blocked(RingBlocker.NOTIFICATIONS_OFF),
            resolve(RegistrationStatus.Connected, notificationsAllowed = false, backgroundConnection = true),
        )
    }

    @Test
    fun `signed out login failure shows as offline`() {
        val offline = RegistrationStatus.Offline("Signed out", OfflineKind.HUB)
        assertEquals(HomeStatus.Offline("Signed out"), resolve(offline))
    }

    @Test
    fun `the background connection says so only while it is logged in`() {
        assertEquals(
            HomeStatus.Ready(ReadyVia.BACKGROUND_CONNECTION),
            resolve(RegistrationStatus.Connected, backgroundConnection = true),
        )
        // Logging in again in the background: calls still ring through push meanwhile.
        assertEquals(byPush, resolve(RegistrationStatus.Connecting, backgroundConnection = true))
        val offline = RegistrationStatus.Offline("Could not reach Telnyx", OfflineKind.SERVER)
        assertEquals(HomeStatus.Offline("Could not reach Telnyx"), resolve(offline, backgroundConnection = true))
    }

    @Test
    fun `without push, a live background connection still rings, and says push is missing`() {
        assertEquals(
            HomeStatus.Ready(ReadyVia.BACKGROUND_CONNECTION_NO_PUSH),
            resolve(RegistrationStatus.Connected, hasPushToken = false, backgroundConnection = true),
        )
        assertEquals(
            HomeStatus.Blocked(RingBlocker.NO_PUSH),
            resolve(RegistrationStatus.Connecting, pushConfigured = false, backgroundConnection = true),
        )
    }
}
