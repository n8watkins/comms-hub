package dev.n8builds.commshub.ui.home

import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus
import org.junit.Assert.assertEquals
import org.junit.Test

class HomeStatusResolverTest {

    private fun resolve(
        registration: RegistrationStatus,
        pushConfigured: Boolean = true,
        hasPushToken: Boolean = true,
        notificationsAllowed: Boolean = true,
    ) = HomeStatusResolver.resolve(registration, pushConfigured, hasPushToken, notificationsAllowed)

    @Test
    fun `opening the app with push ready shows ready while the login runs`() {
        assertEquals(HomeStatus.Ready, resolve(RegistrationStatus.Connecting))
        assertEquals(HomeStatus.Ready, resolve(RegistrationStatus.Idle))
    }

    @Test
    fun `ready stays ready once the socket is up`() {
        assertEquals(HomeStatus.Ready, resolve(RegistrationStatus.Connected))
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
    }

    @Test
    fun `signed out login failure shows as offline`() {
        val offline = RegistrationStatus.Offline("Signed out", OfflineKind.HUB)
        assertEquals(HomeStatus.Offline("Signed out"), resolve(offline))
    }
}
