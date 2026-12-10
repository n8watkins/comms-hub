package dev.n8builds.commshub.update

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** The answer to "is there a newer build?". */
sealed interface LatestResult {
    data class Found(val build: LatestBuild) : LatestResult

    /** The server has nothing published (404 `no_build`). */
    data object NoBuild : LatestResult
    data class Failed(val problem: UpdateProblem) : LatestResult
}

sealed interface DownloadResult {
    /** The file is complete and matches the announced size and SHA-256. */
    data class Verified(val apk: File) : DownloadResult

    /** Stopped on purpose (a call started, or the owner tapped Cancel); the partial file is kept. */
    data object Stopped : DownloadResult
    data class Failed(val problem: UpdateProblem) : DownloadResult
}

/**
 * The two update routes on the Comms Hub server, with the app's existing session:
 * `GET /api/app/latest` and `GET /api/app/download/<versionCode>`.
 *
 * Only the configured base address is ever contacted, over https ([UpdatePolicy.latestUrl]):
 * redirects are never followed, so a download cannot be sent to another host. The session goes in
 * the Authorization header only, as in [dev.n8builds.commshub.hub.HttpHubApi].
 *
 * [urlFor] exists for the unit tests, which talk to a local http server; the app uses the https-only default.
 */
class UpdateServer(
    private val baseUrl: String,
    private val urlFor: (baseUrl: String, versionCode: Int?) -> String? = { base, code ->
        if (code == null) UpdatePolicy.latestUrl(base) else UpdatePolicy.downloadUrl(base, code)
    },
) {

    suspend fun latest(sessionToken: String): LatestResult = withContext(Dispatchers.IO) {
        val url = urlFor(baseUrl, null) ?: return@withContext LatestResult.Failed(UpdateProblem.NOT_SET_UP)
        val connection = try {
            open(url, sessionToken, accept = "application/json")
        } catch (_: IOException) {
            return@withContext LatestResult.Failed(UpdateProblem.NETWORK)
        }
        try {
            val status = connection.responseCode
            val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                ?.use { it.readBytes(MAX_JSON_BYTES) }
            when (status) {
                200 -> UpdatePolicy.parseLatest(body)?.let { LatestResult.Found(it) } ?: LatestResult.Failed(UpdateProblem.SERVER)
                404 -> if (body?.contains("no_build") == true) LatestResult.NoBuild else LatestResult.Failed(UpdateProblem.SERVER)
                401 -> LatestResult.Failed(UpdateProblem.SIGNED_OUT)
                else -> LatestResult.Failed(UpdateProblem.SERVER)
            }
        } catch (_: IOException) {
            LatestResult.Failed(UpdateProblem.NETWORK)
        } finally {
            connection.disconnect()
        }
    }

    /**
     * Downloads [build] into [folder] as a `.apk.part` file, resuming a partial one when the server
     * honors a Range request and starting over when it does not. When complete, checks the size and
     * SHA-256 against [build]; a mismatch deletes the file. A verified file is renamed to `.apk`.
     *
     * [onProgress] gets the bytes on disk so far. [keepGoing] is asked between chunks; false stops
     * and keeps the partial file for later.
     */
    suspend fun download(
        sessionToken: String,
        build: LatestBuild,
        folder: File,
        onProgress: (Long) -> Unit,
        keepGoing: () -> Boolean,
    ): DownloadResult = withContext(Dispatchers.IO) {
        val url = urlFor(baseUrl, build.versionCode) ?: return@withContext DownloadResult.Failed(UpdateProblem.NOT_SET_UP)
        if (!folder.isDirectory && !folder.mkdirs()) return@withContext DownloadResult.Failed(UpdateProblem.NO_SPACE)
        val part = File(folder, UpdatePolicy.partName(build.versionCode))
        val offset = UpdatePolicy.resumeFrom(if (part.exists()) part.length() else 0, build.sizeBytes)
        if (offset == 0L) part.delete()

        val connection = try {
            open(url, sessionToken, accept = "application/vnd.android.package-archive, */*").apply {
                if (offset > 0) setRequestProperty("range", "bytes=$offset-")
            }
        } catch (_: IOException) {
            return@withContext DownloadResult.Failed(UpdateProblem.NETWORK)
        }
        try {
            val status = connection.responseCode
            val plan = UpdatePolicy.planBody(
                requestedOffset = offset,
                status = status,
                contentRange = connection.getHeaderField("content-range"),
                contentLength = connection.contentLengthLong,
                expectedSize = build.sizeBytes,
            )
            val append = when (plan) {
                is BodyPlan.Refuse -> {
                    // A partial file the server will not continue (416, an odd range) would fail the
                    // same way every time: the next try starts over.
                    if (offset > 0 && plan.problem != UpdateProblem.SIGNED_OUT) part.delete()
                    return@withContext DownloadResult.Failed(plan.problem)
                }
                is BodyPlan.Append -> true
                BodyPlan.Restart -> false
            }
            var written = if (append) offset else 0L
            onProgress(written)
            connection.inputStream.use { input ->
                FileOutputStream(part, append).use { output ->
                    val buffer = ByteArray(BUFFER_BYTES)
                    var sinceReport = 0L
                    while (true) {
                        if (!keepGoing() || !currentCoroutineContext().isActive) {
                            return@withContext DownloadResult.Stopped
                        }
                        val read = input.read(buffer)
                        if (read < 0) break
                        written += read
                        if (written > build.sizeBytes) {
                            // More than announced: not the file we were promised.
                            output.close()
                            part.delete()
                            return@withContext DownloadResult.Failed(UpdateProblem.WRONG_SIZE)
                        }
                        output.write(buffer, 0, read)
                        sinceReport += read
                        if (sinceReport >= PROGRESS_STEP_BYTES) {
                            sinceReport = 0
                            onProgress(written)
                        }
                    }
                    output.fd.sync()
                }
            }
            onProgress(written)
            if (written < build.sizeBytes) {
                // The server closed early: keep what arrived and resume next time.
                return@withContext DownloadResult.Failed(UpdateProblem.NETWORK)
            }
            when (val problem = verify(part, build)) {
                null -> {
                    val apk = File(folder, UpdatePolicy.apkName(build.versionCode))
                    apk.delete()
                    if (part.renameTo(apk)) DownloadResult.Verified(apk) else DownloadResult.Failed(UpdateProblem.NO_SPACE)
                }
                else -> {
                    part.delete()
                    DownloadResult.Failed(problem)
                }
            }
        } catch (_: IOException) {
            DownloadResult.Failed(UpdateProblem.NETWORK)
        } finally {
            connection.disconnect()
        }
    }

    private fun open(url: String, sessionToken: String, accept: String): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = CONNECT_TIMEOUT_MILLIS
            readTimeout = READ_TIMEOUT_MILLIS
            instanceFollowRedirects = false
            useCaches = false
            setRequestProperty("accept", accept)
            // Without this, Android's client asks for gzip and unpacks it, and the byte counts no longer
            // match Content-Length or a Range.
            setRequestProperty("accept-encoding", "identity")
            setRequestProperty("authorization", "Bearer $sessionToken")
        }

    companion object {
        private const val CONNECT_TIMEOUT_MILLIS = 15_000
        private const val READ_TIMEOUT_MILLIS = 30_000
        private const val BUFFER_BYTES = 64 * 1024
        private const val PROGRESS_STEP_BYTES = 512 * 1024L
        private const val MAX_JSON_BYTES = 64 * 1024

        /** Checks a file on disk against [build]: null when its size and SHA-256 match. */
        fun verify(file: File, build: LatestBuild): UpdateProblem? {
            if (!file.isFile) return UpdateProblem.WRONG_SIZE
            val size = file.length()
            if (size != build.sizeBytes) return UpdatePolicy.verify(size, "", build)
            return UpdatePolicy.verify(size, sha256Hex(file), build)
        }

        fun sha256Hex(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(BUFFER_BYTES)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        /** Reads at most [limit] bytes as UTF-8, so a broken answer cannot fill memory. */
        private fun java.io.InputStream.readBytes(limit: Int): String {
            val out = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(8 * 1024)
            while (out.size() < limit) {
                val read = read(buffer, 0, minOf(buffer.size, limit - out.size()))
                if (read < 0) break
                out.write(buffer, 0, read)
            }
            return out.toString(Charsets.UTF_8.name())
        }
    }
}
