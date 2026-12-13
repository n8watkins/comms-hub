package dev.n8builds.commshub.hub

import dev.n8builds.commshub.auth.GoogleSignInResult
import dev.n8builds.commshub.auth.SignInProblem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HubResponsesTest {

    private fun err(code: String, message: String = "A sentence.") = """{"error":{"code":"$code","message":"$message"}}"""

    @Test
    fun `server error codes become the errors the app acts on`() {
        assertEquals(HubError.NotAllowed, HubResponses.error(403, err("not_allowed")))
        assertEquals(HubError.RateLimited, HubResponses.error(429, err("rate_limited")))
        assertEquals(HubError.RateLimited, HubResponses.error(429, null))
        assertEquals(HubError.SessionRevoked, HubResponses.error(401, err("unauthorized")))
        assertEquals(HubError.SessionRevoked, HubResponses.error(401, "not json"))
        assertEquals(HubError.NotSetUp("Calling is not set up."), HubResponses.error(503, err("calling_not_configured", "Calling is not set up.")))
        assertEquals(HubError.NotSetUp("Sign-in is off."), HubResponses.error(503, err("sign_in_not_configured", "Sign-in is off.")))
        assertEquals(HubError.Unreachable, HubResponses.error(502, err("calling_unavailable")))
        assertEquals(HubError.Unreachable, HubResponses.error(500, null))
        // An expired or unreadable Google token is not "signed out": it is shown with the server's sentence.
        assertEquals(HubError.Refused("google_token_expired", "Expired."), HubResponses.error(401, err("google_token_expired", "Expired.")))
        assertEquals(HubError.Refused("http_418", "The server refused the request (418)."), HubResponses.error(418, ""))
    }

    @Test
    fun `reads a sign-in answer`() {
        val token = "chd_" + "b".repeat(43)
        val body = """{"session":{"token":"$token","device":{"id":"d1","name":"Pixel 9"}},"account":{"email":"owner@example.test"},
            "businessNumber":"+15555550142","assistantName":"Hazel","calling":{"configured":true}}"""
        val answer = HubResponses.signIn(body)!!
        assertEquals(token, answer.session.token)
        assertEquals("d1", answer.session.deviceId)
        assertEquals("owner@example.test", answer.session.email)
        assertEquals("+15555550142", answer.session.businessNumber)
        assertTrue(answer.callingConfigured)
    }

    @Test
    fun `refuses a sign-in answer without a well-formed session, and drops a number that is not E164`() {
        assertNull(HubResponses.signIn("""{"session":{"token":"nope","device":{"id":"d1"}}}"""))
        assertNull(HubResponses.signIn("""{"session":{"token":"chd_${"b".repeat(43)}","device":{}}}"""))
        assertNull(HubResponses.signIn("[]"))
        assertNull(HubResponses.signIn(null))
        val answer = HubResponses.signIn("""{"session":{"token":"chd_${"b".repeat(43)}","device":{"id":"d1"}},"businessNumber":"555-0142"}""")!!
        assertNull(answer.session.businessNumber)
        assertFalse(answer.callingConfigured)
    }

    @Test
    fun `reads the one-time nonce only in the shape the server issues`() {
        val nonce = "N".repeat(43)
        assertEquals(nonce, HubResponses.nonce("""{"nonce":"$nonce","expiresAt":"2030-03-17T17:46:40.000Z"}"""))
        assertNull(HubResponses.nonce("""{"nonce":"short"}"""))
        assertNull(HubResponses.nonce("""{"nonce":"${"N".repeat(44)}"}"""))
        assertNull(HubResponses.nonce("""{"nonce":"${"N".repeat(42)} "}"""))
        assertNull(HubResponses.nonce("""{"nonce":42}"""))
        assertNull(HubResponses.nonce("""{}"""))
        assertNull(HubResponses.nonce("[]"))
        assertNull(HubResponses.nonce(null))
    }

    @Test
    fun `nonce refusals are shown with the server's sentence, and a busy server is a retry`() {
        assertEquals(
            HubError.Refused("google_nonce_invalid", "Try again."),
            HubResponses.error(401, err("google_nonce_invalid", "Try again.")),
        )
        assertEquals(
            HubError.Refused("google_nonce_expired", "Too slow."),
            HubResponses.error(401, err("google_nonce_expired", "Too slow.")),
        )
        assertEquals(HubError.Unreachable, HubResponses.error(503, err("unavailable")))
    }

    @Test
    fun `reads a calling token and its expiry`() {
        val token = HubResponses.callingToken("""{"token":"aaa.bbb.ccc","expiresAt":"2030-03-17T17:46:40.000Z"}""", nowMillis = 0)!!
        assertEquals("aaa.bbb.ccc", token.token)
        assertEquals(1_900_000_000_000L, token.expiresAtMillis)
        val noExpiry = HubResponses.callingToken("""{"token":"aaa.bbb.ccc","expiresAt":"soon"}""", nowMillis = 1_000)!!
        assertEquals(1_000 + HubResponses.FALLBACK_LIFETIME_MILLIS, noExpiry.expiresAtMillis)
        assertNull(HubResponses.callingToken("""{"expiresAt":"2030-03-17T17:46:40.000Z"}""", 0))
    }

    @Test
    fun `sign-in problems follow the error`() {
        assertEquals(SignInProblem.NotAllowed, SignInProblem.from(HubError.NotAllowed))
        assertEquals(SignInProblem.NoNetwork, SignInProblem.from(HubError.NoNetwork))
        assertEquals(SignInProblem.ServerUnreachable, SignInProblem.from(HubError.Unreachable))
        assertEquals(SignInProblem.RateLimited, SignInProblem.from(HubError.RateLimited))
        assertEquals(SignInProblem.NotSetUp("x"), SignInProblem.from(HubError.NotSetUp("x")))
        assertEquals(SignInProblem.Other("Expired."), SignInProblem.from(HubError.Refused("google_token_expired", "Expired.")))
        assertEquals(SignInProblem.Cancelled, SignInProblem.from(GoogleSignInResult.Cancelled))
        assertEquals(SignInProblem.NoGoogleAccount, SignInProblem.from(GoogleSignInResult.NoAccount))
        assertNull(SignInProblem.from(GoogleSignInResult.Token("id-token")))
        assertFalse(GoogleSignInResult.Token("id-token").toString().contains("id-token"))
    }

    @Test
    fun `a booking decision Google refused keeps its sentence instead of reading as unreachable`() {
        assertEquals(HubError.Refused("google_refused", "Try again."), HubResponses.error(502, err("google_refused", "Try again.")))
        assertEquals(HubError.Refused("hold_not_deleted", "Delete it."), HubResponses.error(502, err("hold_not_deleted", "Delete it.")))
        assertEquals(HubError.Unreachable, HubResponses.error(500, err("server_error")))
    }
}
