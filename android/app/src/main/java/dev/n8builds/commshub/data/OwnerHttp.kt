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
    ): HubResult<T> = when (val answer = exchange(method, path, session, jsonBody)) {
        is HubResult.Failed -> answer
        is HubResult.Ok -> if (answer.value.status in 200..299) {
            read(answer.value.body)?.let { HubResult.Ok(it) } ?: HubResult.Failed(HubError.Unreachable)
        } else {
            HubResult.Failed(HubResponses.error(answer.value.status, answer.value.body))
        }
    }

    /**
     * Sends [method] to [path] and returns the status and body of whatever the server answered, a refusal included;
     * only "no answer at all" is a failure. For routes whose refusals carry data the app needs (a text send's `text`).
     * [headers] are added as they are.
     */
    suspend fun exchange(
        method: String,
        path: String,
        session: AppSession,
        jsonBody: String? = null,
        headers: Map<String, String> = emptyMap(),
    ): HubResult<RawAnswer> {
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
                headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
                if (jsonBody != null) {
                    connection.doOutput = true
                    connection.setRequestProperty("content-type", "application/json")
                    connection.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) }
                }
                val status = connection.responseCode
                val text = (if (status in 200..299) connection.inputStream else connection.errorStream)
                    ?.use { stream -> stream.readBytes().toString(Charsets.UTF_8) }
                HubResult.Ok(RawAnswer(status, text))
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

/** A server's answer as it came: the HTTP status and the body (null when there was none). */
data class RawAnswer(val status: Int, val body: String?)
