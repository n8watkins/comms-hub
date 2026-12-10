package dev.n8builds.commshub.hub

import com.sun.net.httpserver.HttpServer
import dev.n8builds.commshub.data.TEST_SESSION
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetAddress
import java.net.InetSocketAddress

/** How an outgoing call ended, asked over a real local socket (`GET /api/calling/outgoing`). */
class HttpHubApiOutgoingTest {

    private class Seen(val method: String, val path: String, val query: String?)

    private lateinit var server: HttpServer
    private val seen = mutableListOf<Seen>()
    private var status = 200
    private var answer = ""

    @Before
    fun start() {
        server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/") { exchange ->
            seen += Seen(exchange.requestMethod, exchange.requestURI.path, exchange.requestURI.rawQuery)
            val bytes = answer.toByteArray()
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @After
    fun stop() = server.stop(0)

    private fun api() = HttpHubApi("http://127.0.0.1:${server.address.port}", isOnline = { true })

    @Test
    fun `asks for the number and start time and returns the outcome`() = runTest {
        answer = """{"call":{"id":"c1","outcome":"busy","status":"completed"}}"""
        val result = api().outgoingResult(TEST_SESSION, "+12125550123", 1_700_000_000_000)
        assertEquals(HubResult.Ok("busy"), result)
        val request = seen.single()
        assertEquals("GET", request.method)
        assertEquals("/api/calling/outgoing", request.path)
        assertEquals("to=%2B12125550123&since=2023-11-14T22%3A13%3A20Z", request.query)
    }

    @Test
    fun `no call yet, no outcome yet, or a strange outcome is no answer`() = runTest {
        answer = """{"call":null}"""
        assertEquals(HubResult.Ok(null), api().outgoingResult(TEST_SESSION, "+12125550123", 0))
        answer = """{"call":{"id":"c1","outcome":null,"status":"initiated"}}"""
        assertEquals(HubResult.Ok(null), api().outgoingResult(TEST_SESSION, "+12125550123", 0))
        answer = """{"call":{"id":"c1","outcome":"<script>","status":"completed"}}"""
        assertEquals(HubResult.Ok(null), api().outgoingResult(TEST_SESSION, "+12125550123", 0))
        answer = """{"call":{"id":"c1","outcome":"refused:premium"}}"""
        assertEquals(HubResult.Ok("refused:premium"), api().outgoingResult(TEST_SESSION, "+12125550123", 0))
    }

    @Test
    fun `a server error is a failure`() = runTest {
        status = 401
        answer = """{"error":{"code":"unauthorized","message":"Sign in."}}"""
        assertTrue(api().outgoingResult(TEST_SESSION, "+12125550123", 0) is HubResult.Failed)
    }
}
