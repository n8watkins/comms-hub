package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.MemoryStore
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushRegistrationTest {

    private val store = MemoryStore()
    private val sent = mutableListOf<Pair<String, String>>()
    private var answer: HubResult<Unit> = HubResult.Ok(Unit)
    private var session: AppSession? = TEST_SESSION
    private var token: String? = "fcm-token-" + "a".repeat(30)
    private var revoked = 0

    private val registration = PushRegistration(
        api = { s, t ->
            sent += s.deviceId to t
            answer
        },
        store = store,
        session = { session },
        currentToken = { token },
        onSessionRevoked = { revoked++ },
    )

    @Test
    fun `registers once, and again only when the id or the session changes`() = runTest {
        assertTrue(registration.sync())
        assertTrue(registration.sync())
        assertEquals(1, sent.size)

        token = "fcm-token-" + "b".repeat(30)
        assertTrue(registration.sync())
        session = TEST_SESSION.copy(deviceId = "dev-2")
        assertTrue(registration.sync())
        assertEquals(listOf("dev-1", "dev-1", "dev-2"), sent.map { it.first })
    }

    @Test
    fun `the marker keeps no token`() = runTest {
        registration.sync()
        val marker = store.values[PushRegistration.KEY_REGISTERED]!!
        assertFalse(marker.contains(token!!))
        assertFalse(marker.contains(TEST_SESSION.token))
    }

    @Test
    fun `nothing is sent signed out or without an id`() = runTest {
        session = null
        assertFalse(registration.sync())
        session = TEST_SESSION
        token = null
        assertFalse(registration.sync())
        assertTrue(sent.isEmpty())
    }

    @Test
    fun `a failure is tried again next time, and a 401 signs out`() = runTest {
        answer = HubResult.Failed(HubError.Unreachable)
        assertFalse(registration.sync())
        answer = HubResult.Failed(HubError.SessionRevoked)
        assertFalse(registration.sync())
        assertEquals(1, revoked)
        answer = HubResult.Ok(Unit)
        assertTrue(registration.sync())
        assertEquals(3, sent.size)
    }

    @Test
    fun `after sign-out the next session registers again`() = runTest {
        registration.sync()
        registration.forget()
        registration.sync()
        assertEquals(2, sent.size)
    }
}
