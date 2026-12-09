package dev.n8builds.commshub.hub

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallingToken
import dev.n8builds.commshub.data.FakeCipher
import dev.n8builds.commshub.data.MemoryStore
import dev.n8builds.commshub.data.SessionStore
import dev.n8builds.commshub.data.TEST_SESSION
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallingTokensTest {

    private var now = 1_000_000_000L
    private val hour = 60 * 60 * 1000L

    private class FakeApi : HubApi {
        val answers = ArrayDeque<HubResult<CallingToken>>()
        var calls = 0
        override suspend fun signInNonce(): HubResult<String> = error("not used")
        override suspend fun signInWithGoogle(idToken: String, deviceName: String): HubResult<SignInAnswer> = error("not used")
        override suspend fun callingToken(session: AppSession): HubResult<CallingToken> {
            calls++
            return answers.removeFirst()
        }
        override suspend fun businessNumber(session: AppSession): HubResult<String?> = error("not used")
        override suspend fun signOut(session: AppSession): HubResult<Unit> = error("not used")
    }

    private val store = SessionStore(FakeCipher(), MemoryStore())
    private val api = FakeApi()
    private val revoked = mutableListOf<AppSession>()
    private val tokens = CallingTokens(store, api, onSessionRevoked = { revoked += it }, clock = { now })

    @Test
    fun `signed out phones get no token and do not ask the server`() = runTest {
        assertEquals(LoginResult.SignedOut, tokens.login(fresh = false))
        assertEquals(0, api.calls)
    }

    @Test
    fun `fetches a token, keeps it encrypted, and reuses it while it has life left`() = runTest {
        store.save(TEST_SESSION)
        val first = CallingToken("t1", now + 24 * hour)
        api.answers += HubResult.Ok(first)
        assertEquals(LoginResult.Ready(first, "+15555550100"), tokens.login(fresh = false))
        assertEquals(first, store.loadCallingToken())

        now += 20 * hour
        assertEquals(LoginResult.Ready(first, "+15555550100"), tokens.login(fresh = false))
        assertEquals(1, api.calls)
    }

    @Test
    fun `asks for a new token close to expiry, or when Telnyx refused the cached one`() = runTest {
        store.save(TEST_SESSION)
        store.saveCallingToken(CallingToken("old", now + 10 * 60 * 1000L))
        val fresh = CallingToken("new", now + 24 * hour)
        api.answers += HubResult.Ok(fresh)
        assertEquals(LoginResult.Ready(fresh, "+15555550100"), tokens.login(fresh = false))

        val newer = CallingToken("newer", now + 24 * hour)
        api.answers += HubResult.Ok(newer)
        assertEquals(LoginResult.Ready(newer, "+15555550100"), tokens.login(fresh = true))
        assertEquals(2, api.calls)
    }

    @Test
    fun `a revoked session signs the phone out`() = runTest {
        store.save(TEST_SESSION)
        api.answers += HubResult.Failed(HubError.SessionRevoked)
        assertEquals(LoginResult.SignedOut, tokens.login(fresh = false))
        assertEquals(listOf(TEST_SESSION), revoked)
    }

    @Test
    fun `other failures are reported and keep the session`() = runTest {
        store.save(TEST_SESSION)
        api.answers += HubResult.Failed(HubError.Unreachable)
        api.answers += HubResult.Failed(HubError.NotSetUp("Calling is not set up."))
        assertEquals(LoginResult.Failed(HubError.Unreachable), tokens.login(fresh = false))
        assertEquals(LoginResult.Failed(HubError.NotSetUp("Calling is not set up.")), tokens.login(fresh = false))
        assertEquals(TEST_SESSION, store.load())
        assertNull(store.loadCallingToken())
        assertEquals(emptyList<AppSession>(), revoked)
    }
}
