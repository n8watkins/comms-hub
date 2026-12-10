package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * One request to the Worker's owner API with the app's device token. The call history, the voicemail
 * list, the contacts and the block list all go through it, so they fail the same way. Nothing here is
 * ever logged: bodies and paths hold the owner's numbers and names.
 */
class OwnerHttp(
    private val baseUrl: String,
    private val isOnline: () -> Boolean,
) {

    /**
     * Sends [method] to [path]; [jsonBody] is sent as a JSON object when not null. A 2xx answer goes to
     * [read], which returns null for an answer the app cannot read (reported as unreachable).
     */
    suspend fun <T : Any> request(
        method: String,
        path: String,
        session: AppSession,
        jsonBody: String? = null,
        read: (String?) -> T?,
    ): HubResult<T> {
        if (baseUrl.isEmpty()) return HubResult.Failed(HubError.NotSetUp("This build has no Comms Hub server address."))
        if (!isOnline()) return HubResult.Failed(HubError.NoNetwork)
        return withContext(Dispatchers.IO) {
            val connection = try {
                URL(baseUrl + path).openConnection() as HttpURLConnection
            } catch (_: IOException) {
                return@withContext HubResult.Failed(HubError.Unreachable)
            }
            try {
                connection.requestMethod = method
                connection.connectTimeout = TIMEOUT_MILLIS
                connection.readTimeout = TIMEOUT_MILLIS
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.setRequestProperty("accept", "application/json")
                connection.setRequestProperty("authorization", "Bearer ${session.token}")
                if (jsonBody != null) {
                    connection.doOutput = true
                    connection.setRequestProperty("content-type", "application/json")
                    connection.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) }
                }
                val status = connection.responseCode
                val text = (if (status in 200..299) connection.inputStream else connection.errorStream)
                    ?.use { stream -> stream.readBytes().toString(Charsets.UTF_8) }
                if (status in 200..299) {
                    read(text)?.let { HubResult.Ok(it) } ?: HubResult.Failed(HubError.Unreachable)
                } else {
                    HubResult.Failed(HubResponses.error(status, text))
                }
            } catch (_: IOException) {
                HubResult.Failed(if (isOnline()) HubError.Unreachable else HubError.NoNetwork)
            } finally {
                connection.disconnect()
            }
        }
    }

    private companion object {
        const val TIMEOUT_MILLIS = 10_000
    }
}
