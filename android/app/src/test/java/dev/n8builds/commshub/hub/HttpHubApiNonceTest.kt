package dev.n8builds.commshub.hub

import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetAddress
import java.net.InetSocketAddress

/** The nonce request over a real local socket: method, path, no body, no cookie, and the answers it understands. */
class HttpHubApiNonceTest {

    private class Seen(val method: String, val path: String, val headers: Map<String, List<String>>, val body: String)

    private lateinit var server: HttpServer
    private val seen = mutableListOf<Seen>()
    private var status = 200
    private var answer = ""

    @Before
    fun start() {
        server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/") { exchange ->
            seen += Seen(
                exchange.requestMethod,
                exchange.requestURI.path,
                exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value },
                exchange.requestBody.readBytes().toString(Charsets.UTF_8),
            )
            val bytes = answer.toByteArray()
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @After
    fun stop() = server.stop(0)

    private fun api(online: Boolean = true) =
        HttpHubApi("http://127.0.0.1:${server.address.port}", isOnline = { online })

    @Test
    fun `asks GET api auth google with nothing else and returns the nonce`() = runTest {
        val nonce = "x".repeat(43)
        answer = """{"nonce":"$nonce","expiresAt":"2030-03-17T17:46:40.000Z"}"""
        assertEquals(HubResult.Ok(nonce), api().signInNonce())
        val request = seen.single()
        assertEquals("GET", request.method)
        assertEquals("/api/auth/google", request.path)
        assertEquals("", request.body)
        assertNull(request.headers["cookie"])
        assertNull(request.headers["origin"])
        assertNull(request.headers["authorization"])
    }

    @Test
    fun `a malformed nonce answer is a failure, not a token to send to Google`() = runTest {
        answer = """{"nonce":"short"}"""
        assertEquals(HubResult.Failed(HubError.Unreachable), api().signInNonce())
    }

    @Test
    fun `a server that is not set up, rate limited or offline is reported as such`() = runTest {
        status = 503
        answer = """{"error":{"code":"sign_in_not_configured","message":"Not yet."}}"""
        assertEquals(HubResult.Failed(HubError.NotSetUp("Not yet.")), api().signInNonce())
        status = 429
        answer = """{"error":{"code":"rate_limited","message":"Slow down."}}"""
        assertEquals(HubResult.Failed(HubError.RateLimited), api().signInNonce())
        val before = seen.size
        assertEquals(HubResult.Failed(HubError.NoNetwork), api(online = false).signInNonce())
        assertTrue(seen.size == before)
    }
}
