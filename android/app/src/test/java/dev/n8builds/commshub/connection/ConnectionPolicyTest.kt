package dev.n8builds.commshub.connection

import dev.n8builds.commshub.hub.CallingTokens
import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionPolicyTest {

    @Test
    fun `the background service runs only while signed in with the switch on`() {
        assertTrue(ConnectionPolicy.serviceShouldRun(signedIn = true, stayConnected = true))
        assertFalse(ConnectionPolicy.serviceShouldRun(signedIn = true, stayConnected = false))
        assertFalse(ConnectionPolicy.serviceShouldRun(signedIn = false, stayConnected = true))
        assertFalse(ConnectionPolicy.serviceShouldRun(signedIn = false, stayConnected = false))
    }

    @Test
    fun `the socket is held for the screen, a call or the background service, never signed out`() {
        fun wanted(signedIn: Boolean = true, fg: Boolean = false, call: Boolean = false, service: Boolean = false) =
            ConnectionPolicy.socketWanted(signedIn, fg, call, service)

        assertFalse(wanted())
        assertTrue(wanted(fg = true))
        assertTrue(wanted(call = true))
        assertTrue(wanted(service = true))
        assertFalse(wanted(signedIn = false, fg = true, call = true, service = true))
    }

    @Test
    fun `only a failed login with a network is retried`() {
        val server = RegistrationStatus.Offline("Could not reach Telnyx", OfflineKind.SERVER)
        val hub = RegistrationStatus.Offline("Could not reach the Comms Hub server", OfflineKind.HUB)
        val noNetwork = RegistrationStatus.Offline("No internet connection", OfflineKind.NO_NETWORK)
        assertTrue(ConnectionPolicy.shouldRetry(server, online = true))
        assertTrue(ConnectionPolicy.shouldRetry(hub, online = true))
        assertFalse(ConnectionPolicy.shouldRetry(server, online = false))
        assertFalse(ConnectionPolicy.shouldRetry(noNetwork, online = true))
        listOf(RegistrationStatus.Connected, RegistrationStatus.Connecting, RegistrationStatus.Idle)
            .forEach { assertFalse(ConnectionPolicy.shouldRetry(it, online = true)) }
    }

    @Test
    fun `backoff doubles from ten seconds and stops growing at ten minutes`() {
        val backoff = ReconnectBackoff()
        val seconds = (0..9).map { backoff.delayFor(it) / 1000 }
        assertEquals(listOf(10L, 20L, 40L, 80L, 160L, 320L, 600L, 600L, 600L, 600L), seconds)
    }

    @Test
    fun `backoff survives absurd attempt counts without overflowing`() {
        val backoff = ReconnectBackoff()
        assertEquals(ReconnectBackoff.CAP_MILLIS, backoff.delayFor(Int.MAX_VALUE))
        assertEquals(ReconnectBackoff.BASE_MILLIS, backoff.delayFor(-3))
    }

    @Test
    fun `jitter spreads a wait but never past the cap or under the base`() {
        val up = ReconnectBackoff(jitter = { it / 5 })
        assertEquals(12_000L, up.delayFor(0))
        assertEquals(ReconnectBackoff.CAP_MILLIS, up.delayFor(20))
        val down = ReconnectBackoff(jitter = { -it })
        assertEquals(ReconnectBackoff.BASE_MILLIS, down.delayFor(3))
    }

    @Test
    fun `a connected phone logs in again ten minutes before its token expires`() {
        val now = 1_000_000_000L
        val hour = 60 * 60 * 1000L
        assertEquals(24 * hour - CallingTokens.REFRESH_BEFORE_MILLIS, TokenRefresh.delayMillis(now + 24 * hour, now))
    }

    @Test
    fun `a token close to or past expiry is refreshed after a minute, never in a loop`() {
        val now = 1_000_000_000L
        assertEquals(TokenRefresh.MIN_DELAY_MILLIS, TokenRefresh.delayMillis(now + 5 * 60 * 1000L, now))
        assertEquals(TokenRefresh.MIN_DELAY_MILLIS, TokenRefresh.delayMillis(now - 1, now))
    }
}
