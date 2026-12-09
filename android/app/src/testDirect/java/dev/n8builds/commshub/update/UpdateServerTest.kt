package dev.n8builds.commshub.update

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.MessageDigest
import kotlin.random.Random

/** The two update routes against a fake server on a local socket, as the contract describes them. */
class UpdateServerTest {

    @get:Rule
    val temp = TemporaryFolder()

    private class Seen(val path: String, val headers: Map<String, List<String>>)

    private lateinit var server: HttpServer
    private val seen = mutableListOf<Seen>()

    /** What the fake answers; set per test. */
    private var handler: (HttpExchange) -> Unit = { it.sendResponseHeaders(500, -1) }

    private val apkBytes = Random(7).nextBytes(300_000)
    private val apkSha = MessageDigest.getInstance("SHA-256").digest(apkBytes).joinToString("") { "%02x".format(it) }
    private val build = LatestBuild(4, "0.1.3", apkBytes.size.toLong(), apkSha, "", "2026-12-09T12:00:00Z")
    private val token = "chd_" + "a".repeat(43)

    @Before
    fun start() {
        server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/") { exchange ->
            seen += Seen(exchange.requestURI.path, exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value })
            handler(exchange)
            exchange.close()
        }
        server.start()
    }

    @After
    fun stop() = server.stop(0)

    /** The real address rules, except that the fake listens on plain http. */
    private fun api() = UpdateServer("http://127.0.0.1:${server.address.port}") { base, code ->
        if (code == null) "$base/api/app/latest" else "$base/api/app/download/$code"
    }

    private fun folder(): File = temp.newFolder("updates")

    private fun HttpExchange.send(status: Int, body: ByteArray, headers: Map<String, String> = emptyMap()) {
        headers.forEach { (name, value) -> responseHeaders.add(name, value) }
        sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong())
        if (body.isNotEmpty()) responseBody.use { it.write(body) }
    }

    /** Serves the APK, honoring `Range: bytes=N-` when [ranges] is true. */
    private fun serveApk(ranges: Boolean = true, bytes: ByteArray = apkBytes) {
        handler = { exchange ->
            val range = exchange.requestHeaders.getFirst("range")
            val start = range?.removePrefix("bytes=")?.removeSuffix("-")?.toIntOrNull()
            if (ranges && start != null) {
                exchange.send(206, bytes.copyOfRange(start, bytes.size), mapOf("content-range" to "bytes $start-${bytes.size - 1}/${bytes.size}"))
            } else {
                exchange.send(200, bytes)
            }
        }
    }

    private suspend fun download(folder: File, keepGoing: () -> Boolean = { true }) =
        api().download(token, build, folder, onProgress = {}, keepGoing = keepGoing)

    // region latest

    @Test
    fun `latest sends the session and reads the build`() = runTest {
        handler = {
            it.send(200, """{"versionCode":4,"versionName":"0.1.3","sizeBytes":${build.sizeBytes},"sha256":"$apkSha","notes":"","publishedAt":"2026-12-09T12:00:00Z"}""".toByteArray())
        }
        assertEquals(LatestResult.Found(build), api().latest(token))
        val request = seen.single()
        assertEquals("/api/app/latest", request.path)
        assertEquals(listOf("Bearer $token"), request.headers["authorization"])
        assertEquals(null, request.headers["cookie"])
    }

    @Test
    fun `nothing published is no build, not an error`() = runTest {
        handler = { it.send(404, """{"error":"no_build"}""".toByteArray()) }
        assertEquals(LatestResult.NoBuild, api().latest(token))
    }

    @Test
    fun `a revoked session, a server error, a redirect and a broken answer are failures`() = runTest {
        handler = { it.send(401, """{"error":{"code":"unauthorized"}}""".toByteArray()) }
        assertEquals(LatestResult.Failed(UpdateProblem.SIGNED_OUT), api().latest(token))
        handler = { it.send(500, ByteArray(0)) }
        assertEquals(LatestResult.Failed(UpdateProblem.SERVER), api().latest(token))
        handler = { it.send(302, ByteArray(0), mapOf("location" to "https://elsewhere.example/latest")) }
        assertEquals(LatestResult.Failed(UpdateProblem.SERVER), api().latest(token))
        handler = { it.send(200, """{"versionCode":4}""".toByteArray()) }
        assertEquals(LatestResult.Failed(UpdateProblem.SERVER), api().latest(token))
    }

    @Test
    fun `an http base address is never contacted by the real rules`() = runTest {
        val real = UpdateServer("http://127.0.0.1:${server.address.port}")
        assertEquals(LatestResult.Failed(UpdateProblem.NOT_SET_UP), real.latest(token))
        assertEquals(DownloadResult.Failed(UpdateProblem.NOT_SET_UP), real.download(token, build, folder(), {}, { true }))
        assertTrue(seen.isEmpty())
    }

    // endregion

    // region download

    @Test
    fun `downloads, verifies and renames the APK, with the session and no gzip`() = runTest {
        serveApk()
        val folder = folder()
        val result = download(folder)
        val apk = File(folder, "commshub-4.apk")
        assertEquals(DownloadResult.Verified(apk), result)
        assertArrayEquals(apkBytes, apk.readBytes())
        assertFalse(File(folder, "commshub-4.apk.part").exists())
        val request = seen.single()
        assertEquals("/api/app/download/4", request.path)
        assertEquals(listOf("Bearer $token"), request.headers["authorization"])
        assertEquals(listOf("identity"), request.headers["accept-encoding"])
        assertEquals(null, request.headers["range"])
    }

    @Test
    fun `a partial file resumes with a Range request`() = runTest {
        serveApk()
        val folder = folder()
        File(folder, "commshub-4.apk.part").writeBytes(apkBytes.copyOfRange(0, 100_000))
        assertTrue(download(folder) is DownloadResult.Verified)
        assertEquals(listOf("bytes=100000-"), seen.single().headers["range"])
        assertArrayEquals(apkBytes, File(folder, "commshub-4.apk").readBytes())
    }

    @Test
    fun `a server without Range support restarts the file cleanly`() = runTest {
        serveApk(ranges = false)
        val folder = folder()
        File(folder, "commshub-4.apk.part").writeBytes(ByteArray(100_000) { 1 })
        assertTrue(download(folder) is DownloadResult.Verified)
        assertArrayEquals(apkBytes, File(folder, "commshub-4.apk").readBytes())
    }

    @Test
    fun `a wrong hash deletes the file and says so`() = runTest {
        val tampered = apkBytes.copyOf().also { it[1234] = (it[1234] + 1).toByte() }
        serveApk(bytes = tampered)
        val folder = folder()
        assertEquals(DownloadResult.Failed(UpdateProblem.WRONG_HASH), download(folder))
        assertTrue(folder.list()!!.isEmpty())
    }

    @Test
    fun `a body longer than announced is refused and deleted`() = runTest {
        serveApk(bytes = apkBytes + ByteArray(10))
        val folder = folder()
        assertEquals(DownloadResult.Failed(UpdateProblem.WRONG_SIZE), download(folder))
        assertTrue(folder.list()!!.isEmpty())
    }

    @Test
    fun `a redirect is never followed`() = runTest {
        handler = { it.send(302, ByteArray(0), mapOf("location" to "http://127.0.0.1:1/evil.apk")) }
        val folder = folder()
        assertEquals(DownloadResult.Failed(UpdateProblem.SERVER), download(folder))
        assertEquals(1, seen.size)
        assertTrue(folder.list()!!.isEmpty())
    }

    @Test
    fun `stopping keeps the partial file for later`() = runTest {
        serveApk()
        val folder = folder()
        var chunks = 0
        assertEquals(DownloadResult.Stopped, download(folder, keepGoing = { chunks++ < 2 }))
        val part = File(folder, "commshub-4.apk.part")
        assertTrue(part.exists())
        assertTrue(part.length() in 1 until apkBytes.size)
    }

    @Test
    fun `a revoked session keeps the partial file`() = runTest {
        handler = { it.send(401, ByteArray(0)) }
        val folder = folder()
        File(folder, "commshub-4.apk.part").writeBytes(apkBytes.copyOfRange(0, 1000))
        assertEquals(DownloadResult.Failed(UpdateProblem.SIGNED_OUT), download(folder))
        assertTrue(File(folder, "commshub-4.apk.part").exists())
    }

    @Test
    fun `verify reads a file on disk`() {
        val file = temp.newFile("commshub-4.apk").apply { writeBytes(apkBytes) }
        assertEquals(null, UpdateServer.verify(file, build))
        assertEquals(UpdateProblem.WRONG_SIZE, UpdateServer.verify(file, build.copy(sizeBytes = 1)))
        assertEquals(UpdateProblem.WRONG_HASH, UpdateServer.verify(file, build.copy(sha256 = "0".repeat(64))))
        assertEquals(UpdateProblem.WRONG_SIZE, UpdateServer.verify(File(temp.root, "missing.apk"), build))
    }

    // endregion
}
