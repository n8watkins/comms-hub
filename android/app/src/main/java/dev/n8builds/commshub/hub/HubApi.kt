package dev.n8builds.commshub.hub

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.JsonParseException
import com.google.gson.JsonParser
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallingToken
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.Instant
import java.time.format.DateTimeParseException

/** Why a request to the Comms Hub server failed, in the terms the app acts on. */
sealed interface HubError {
    /** The session was revoked (signed out from the Hub) or never existed: sign in again. */
    data object SessionRevoked : HubError

    /** The Google account is not the one allowed to use Comms Hub. */
    data object NotAllowed : HubError

    /** The phone has no internet connection. */
    data object NoNetwork : HubError

    /** The server could not be reached, timed out, or answered with a server error. */
    data object Unreachable : HubError

    /** Too many sign-in attempts from this address. */
    data object RateLimited : HubError

    /** The server is missing a setting for this (sign-in or calling); [message] says which. */
    data class NotSetUp(val message: String) : HubError

    /** Any other refusal, with the server's own sentence. */
    data class Refused(val code: String, val message: String) : HubError
}

sealed interface HubResult<out T> {
    data class Ok<T>(val value: T) : HubResult<T>
    data class Failed(val error: HubError) : HubResult<Nothing>
}

/** What the server answers to a successful Google sign-in. */
data class SignInAnswer(val session: AppSession, val callingConfigured: Boolean)

/** The few calls the app makes to the Comms Hub server (worker/README.md, "Owner API"). */
interface HubApi {
    /**
     * A one-time nonce for the next Google sign-in (`GET /api/auth/google`). Asking for it also checks that the
     * server answers and is set up, before the user is sent to Google.
     */
    suspend fun signInNonce(): HubResult<String>

    suspend fun signInWithGoogle(idToken: String, deviceName: String): HubResult<SignInAnswer>

    /** A short-lived Telnyx login token for registering this phone. */
    suspend fun callingToken(session: AppSession): HubResult<CallingToken>

    /** The business number as the server has it now (null when unset). */
    suspend fun businessNumber(session: AppSession): HubResult<String?>

    /** Ends the session on the server. A session that is already gone counts as success. */
    suspend fun signOut(session: AppSession): HubResult<Unit>

    /**
     * How the newest outgoing call to [number] (E.164), stored at or after [sinceMillis], ended
     * (`GET /api/calling/outgoing`): an outcome such as `busy`, or null when the server has no answer yet.
     */
    suspend fun outgoingResult(session: AppSession, number: String, sinceMillis: Long): HubResult<String?> = HubResult.Ok(null)
}

/** Turns the server's JSON answers into app values. Pure, so it is unit tested. */
object HubResponses {
    private val gson = Gson()

    /** The error for a non-2xx answer: the stable `error.code` decides, the status is the fallback. */
    fun error(status: Int, body: String?): HubError {
        val parsed = parse(body)?.getAsJsonObject("error")
        val code = parsed?.stringOrNull("code").orEmpty()
        val message = parsed?.stringOrNull("message").orEmpty()
        return when {
            code == "not_allowed" -> HubError.NotAllowed
            code == "rate_limited" || status == 429 -> HubError.RateLimited
            code == "sign_in_not_configured" || code == "calling_not_configured" ->
                HubError.NotSetUp(message.ifEmpty { "The server is not set up for this yet." })
            status == 401 && (code == "unauthorized" || code == "") -> HubError.SessionRevoked
            // These server errors carry what the owner must know (Google refused; the hold was not removed), so they stay refusals.
            status >= 500 && code !in READABLE_SERVER_ERRORS -> HubError.Unreachable
            else -> HubError.Refused(code.ifEmpty { "http_$status" }, message.ifEmpty { "The server refused the request ($status)." })
        }
    }

    fun signIn(body: String?): SignInAnswer? {
        val root = parse(body) ?: return null
        val session = root.getAsJsonObject("session") ?: return null
        val token = session.stringOrNull("token")?.takeIf { TOKEN.matches(it) } ?: return null
        val deviceId = session.getAsJsonObject("device")?.stringOrNull("id")?.takeIf { it.isNotBlank() } ?: return null
        return SignInAnswer(
            session = AppSession(
                token = token,
                deviceId = deviceId,
                email = root.getAsJsonObject("account")?.stringOrNull("email").orEmpty(),
                businessNumber = businessNumber(root),
            ),
            callingConfigured = root.getAsJsonObject("calling")?.get("configured")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false,
        )
    }

    /** The nonce of a `GET /api/auth/google` answer, when it has the shape the server issues. */
    fun nonce(body: String?): String? =
        parse(body)?.stringOrNull("nonce")?.takeIf { NONCE.matches(it) }

    fun callingToken(body: String?, nowMillis: Long): CallingToken? {
        val root = parse(body) ?: return null
        val token = root.stringOrNull("token")?.takeIf { it.isNotBlank() && it.length <= 8192 } ?: return null
        val expires = try {
            root.stringOrNull("expiresAt")?.let { Instant.parse(it).toEpochMilli() }
        } catch (_: DateTimeParseException) {
            null
        }
        // Telnyx documents 24 hours for these tokens; without a readable expiry, assume less.
        return CallingToken(token, expires ?: (nowMillis + FALLBACK_LIFETIME_MILLIS))
    }

    /** The `businessNumber` of a sign-in or session answer, when it is E.164. */
    fun businessNumber(root: JsonObject?): String? =
        root?.stringOrNull("businessNumber")?.takeIf { E164.matches(it) }

    /** The `call.outcome` of a `GET /api/calling/outgoing` answer: a short code, or null when there is none. */
    fun outgoingOutcome(body: String?): String? {
        val call = parse(body)?.get("call")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
        return call.stringOrNull("outcome")?.takeIf { OUTCOME.matches(it) }
    }

    fun parse(body: String?): JsonObject? = try {
        body?.let { JsonParser.parseString(it) }?.takeIf { it.isJsonObject }?.asJsonObject
    } catch (_: JsonParseException) {
        null
    } catch (_: IllegalStateException) {
        null
    }

    fun json(value: Any): String = gson.toJson(value)

    private fun JsonObject.stringOrNull(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private val READABLE_SERVER_ERRORS = setOf("google_refused", "hold_not_deleted", "google_not_connected")
    private val TOKEN = Regex("^chd_[A-Za-z0-9_-]{43}$")
    private val NONCE = Regex("^[A-Za-z0-9_-]{43}$")
    private val OUTCOME = Regex("^[a-z_]{1,32}(:[a-z_]{1,32})?$")
    private val E164 =Regex("^\\+[1-9]\\d{6,14}$")
    const val FALLBACK_LIFETIME_MILLIS = 60 * 60 * 1000L
}

/**
 * [HubApi] over HTTPS with the platform's HttpURLConnection, so the app adds no HTTP library.
 *
 * [isOnline] tells "no internet on this phone" apart from "the server did not answer".
 * No cookie is ever stored or sent: the session goes in the Authorization header only.
 */
class HttpHubApi(
    private val baseUrl: String,
    private val isOnline: () -> Boolean,
    private val clock: () -> Long = System::currentTimeMillis,
) : HubApi {

    override suspend fun signInNonce(): HubResult<String> =
        request("GET", "/api/auth/google", session = null, body = null) { _, body -> HubResponses.nonce(body) }

    override suspend fun signInWithGoogle(idToken: String, deviceName: String): HubResult<SignInAnswer> =
        request("POST", "/api/auth/google", session = null, body = HubResponses.json(mapOf("idToken" to idToken, "deviceName" to deviceName))) { _, body ->
            HubResponses.signIn(body)
        }

    override suspend fun callingToken(session: AppSession): HubResult<CallingToken> =
        request("POST", "/api/calling/token", session, body = null) { _, body -> HubResponses.callingToken(body, clock()) }

    override suspend fun businessNumber(session: AppSession): HubResult<String?> =
        request("GET", "/api/session", session, body = null) { _, body ->
            // A valid answer without a number is a real "none"; an unreadable one is a failure.
            HubResponses.parse(body)?.let { Holder(HubResponses.businessNumber(it)) }
        }.let { result ->
            when (result) {
                is HubResult.Ok -> HubResult.Ok(result.value.value)
                is HubResult.Failed -> result
            }
        }

    override suspend fun signOut(session: AppSession): HubResult<Unit> {
        val result = request("DELETE", "/api/devices/${session.deviceId}", session, body = null) { _, _ -> Unit }
        // 401: the token was already revoked from the Hub; 404: the row is already gone.
        return if (result is HubResult.Failed && (result.error == HubError.SessionRevoked || (result.error as? HubError.Refused)?.code == "not_found")) {
            HubResult.Ok(Unit)
        } else {
            result
        }
    }

    override suspend fun outgoingResult(session: AppSession, number: String, sinceMillis: Long): HubResult<String?> {
        val query = "?to=" + URLEncoder.encode(number, "UTF-8") +
            "&since=" + URLEncoder.encode(Instant.ofEpochMilli(sinceMillis).toString(), "UTF-8")
        return request("GET", "/api/calling/outgoing$query", session, body = null) { _, body ->
            Holder(HubResponses.outgoingOutcome(body))
        }.let { result ->
            when (result) {
                is HubResult.Ok -> HubResult.Ok(result.value.value)
                is HubResult.Failed -> result
            }
        }
    }

    private class Holder<T>(val value: T)

    private suspend fun <T> request(
        method: String,
        path: String,
        session: AppSession?,
        body: String?,
        read: (status: Int, body: String?) -> T?,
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
                session?.let { connection.setRequestProperty("authorization", "Bearer ${it.token}") }
                if (body != null) {
                    connection.doOutput = true
                    connection.setRequestProperty("content-type", "application/json; charset=utf-8")
                    connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
                val status = connection.responseCode
                val text = (if (status in 200..299) connection.inputStream else connection.errorStream)
                    ?.use { stream -> stream.readBytes().toString(Charsets.UTF_8) }
                if (status in 200..299) {
                    read(status, text)?.let { HubResult.Ok(it) } ?: HubResult.Failed(HubError.Unreachable)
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
