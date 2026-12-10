package dev.n8builds.commshub.data

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** What happened to a call, as the server files it (`kind` in `GET /api/calls`). */
enum class CallKind {
    /** The receptionist took the call. */
    ASSISTANT,

    /** The owner answered. */
    HUMAN,

    /** The caller left a recorded voicemail. */
    VOICEMAIL,

    /** Nobody took it and nothing was recorded. */
    MISSED,

    /** The number is on the block list. */
    BLOCKED,

    /** The owner called out from the business number. */
    OUTGOING,

    /** A kind this version of the app does not know. */
    OTHER,
}

/** Whether a call has audio the app can play. */
enum class AudioStatus { READY, SAVING, NONE }

/** One call as the list shows it. Every text is untrusted caller text: show it as plain text only. */
data class CallItem(
    val id: String,
    /** The caller's number in E.164 when it is one; null when withheld. */
    val from: String?,
    /** The best name the server has: the caller's Google contact, else what they gave or their caller id. */
    val name: String?,
    val kind: CallKind,
    /** An ISO-8601 instant, as the server sends it. */
    val startedAt: String,
    val durationSecs: Int?,
    val audio: AudioStatus,
    val gist: String?,
    val isSpam: Boolean,
    /** False until the owner opens the call, in the Hub or here. */
    val seen: Boolean,
)

data class CallPage(val calls: List<CallItem>, val nextCursor: String?)

data class CallFact(val label: String, val value: String)

data class TranscriptLine(val speaker: Speaker, val text: String) {
    enum class Speaker { RECEPTIONIST, CALLER, OTHER }
}

/** One call in full, for the detail screen. */
data class CallDetail(
    val item: CallItem,
    /** The receptionist's one-paragraph summary, when there is one. */
    val summary: String?,
    val nextStep: String?,
    val facts: List<CallFact>,
    /** The words of a voicemail (speech to text), when ready. */
    val voicemailTranscript: String?,
    /** What the caller and the receptionist said, in order. */
    val transcript: List<TranscriptLine>,
)

/** Reads the server's call history JSON (worker/src/api/history.ts). Pure, so it is unit tested. */
object CallHistoryParser {

    fun page(body: String?): CallPage? {
        val root = HubResponses.parse(body) ?: return null
        val array = root.arrayOrNull("calls") ?: return null
        // A row the app cannot read is dropped, not fatal: one odd call must not blank the whole list.
        val calls = array.mapNotNull { element -> element.takeIf { it.isJsonObject }?.asJsonObject?.let(::item) }
        val cursor = root.stringOrNull("nextCursor")?.takeIf { CURSOR.matches(it) }
        return CallPage(calls, cursor)
    }

    fun detail(body: String?): CallDetail? {
        val call = HubResponses.parse(body)?.objectOrNull("call") ?: return null
        val item = item(call) ?: return null
        val summary = call.objectOrNull("summary")
        return CallDetail(
            item = item,
            summary = summary?.text("gist"),
            nextStep = summary?.text("nextStep"),
            facts = summary?.arrayOrNull("facts")?.mapNotNull { fact ->
                val obj = fact.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                val label = obj.text("label") ?: return@mapNotNull null
                val value = obj.text("value") ?: return@mapNotNull null
                CallFact(label, value)
            }.orEmpty(),
            voicemailTranscript = call.text("voicemailTranscript"),
            transcript = call.arrayOrNull("transcript")?.mapNotNull { line ->
                val obj = line.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                val text = obj.text("text") ?: return@mapNotNull null
                val speaker = when (obj.stringOrNull("role")) {
                    "assistant" -> TranscriptLine.Speaker.RECEPTIONIST
                    "caller" -> TranscriptLine.Speaker.CALLER
                    else -> TranscriptLine.Speaker.OTHER
                }
                TranscriptLine(speaker, text)
            }.orEmpty(),
        )
    }

    fun item(obj: JsonObject): CallItem? {
        val id = obj.stringOrNull("id")?.takeIf { SESSION_ID.matches(it) } ?: return null
        val startedAt = obj.stringOrNull("startedAt")?.takeIf { it.isNotBlank() } ?: return null
        val kind = when (obj.stringOrNull("kind")) {
            "assistant" -> CallKind.ASSISTANT
            "human" -> CallKind.HUMAN
            "voicemail" -> CallKind.VOICEMAIL
            "missed" -> CallKind.MISSED
            "blocked" -> CallKind.BLOCKED
            "outgoing" -> CallKind.OUTGOING
            else -> CallKind.OTHER
        }
        return CallItem(
            id = id,
            // On a call the owner placed, `from` is the business number: the other person is `to`.
            from = if (kind == CallKind.OUTGOING) obj.text("to") else obj.text("from"),
            name = obj.objectOrNull("contact")?.text("name") ?: obj.text("name"),
            kind = kind,
            startedAt = startedAt,
            durationSecs = obj.get("durationSecs")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt,
            audio = when (obj.stringOrNull("audio")) {
                "ready" -> AudioStatus.READY
                "saving" -> AudioStatus.SAVING
                else -> AudioStatus.NONE
            },
            gist = obj.text("gist"),
            isSpam = obj.get("isSpam")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean ?: false,
            // A missing flag counts as seen, so an older server never makes every row look new.
            seen = obj.get("seen")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean ?: true,
        )
    }

    private fun JsonObject.stringOrNull(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    /** A non-blank string, or null. */
    private fun JsonObject.text(name: String): String? = stringOrNull(name)?.takeIf { it.isNotBlank() }

    private fun JsonObject.arrayOrNull(name: String): JsonArray? = get(name)?.takeIf(JsonElement::isJsonArray)?.asJsonArray

    private fun JsonObject.objectOrNull(name: String): JsonObject? = get(name)?.takeIf(JsonElement::isJsonObject)?.asJsonObject

    private val SESSION_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
    private val CURSOR = Regex("^[A-Za-z0-9_-]{1,300}$")
}

/** The history routes of the owner API that the app uses. */
interface CallHistoryApi {
    /** `GET /api/calls`: newest first; [cursor] is the previous page's `nextCursor`. */
    suspend fun list(session: AppSession, cursor: String?, limit: Int): HubResult<CallPage>

    /** `GET /api/calls/:id`. */
    suspend fun detail(session: AppSession, id: String): HubResult<CallDetail>

    /** `POST /api/calls/:id/seen`: the first opening counts, as in the Hub. */
    suspend fun markSeen(session: AppSession, id: String): HubResult<Unit>
}

/** Where the audio of a call is served and how the player must ask for it. */
object CallAudio {
    fun url(baseUrl: String, id: String): String = "$baseUrl/api/calls/${URLEncoder.encode(id, "UTF-8")}/audio"

    fun headers(session: AppSession): Map<String, String> = mapOf("Authorization" to "Bearer ${session.token}")
}

/** [CallHistoryApi] over HTTPS, like [dev.n8builds.commshub.hub.HttpHubApi]. Nothing here is ever logged. */
class HttpCallHistoryApi(
    private val baseUrl: String,
    private val isOnline: () -> Boolean,
) : CallHistoryApi {

    override suspend fun list(session: AppSession, cursor: String?, limit: Int): HubResult<CallPage> {
        val query = buildString {
            append("?limit=").append(limit)
            if (cursor != null) append("&cursor=").append(URLEncoder.encode(cursor, "UTF-8"))
        }
        return request("GET", "/api/calls$query", session, CallHistoryParser::page)
    }

    override suspend fun detail(session: AppSession, id: String): HubResult<CallDetail> =
        request("GET", "/api/calls/${URLEncoder.encode(id, "UTF-8")}", session, CallHistoryParser::detail)

    override suspend fun markSeen(session: AppSession, id: String): HubResult<Unit> =
        request("POST", "/api/calls/${URLEncoder.encode(id, "UTF-8")}/seen", session) { Unit }

    private suspend fun <T : Any> request(
        method: String,
        path: String,
        session: AppSession,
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
