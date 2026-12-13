package dev.n8builds.commshub.notify

import com.google.gson.JsonObject
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.OwnerHttp
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * The tab badges: Messages not opened yet, meeting holds waiting for the owner's OK, and incoming texts not opened yet
 * ([texts], always 0 while texting is off; the Messages badge adds it only while texting is on).
 */
data class UnreadCounts(val messages: Int = 0, val meetings: Int = 0, val texts: Int = 0) {
    /** The Messages tab's badge: messages, plus texts when [texting] is on. */
    fun messagesBadge(texting: Boolean): Int = messages + if (texting) texts else 0

    companion object {
        val NONE = UnreadCounts()
    }
}

object CountsParser {
    /**
     * `GET /api/counts`: `{counts: {messages, meetings, texts}}`; null when the answer has another shape. `texts` is
     * newer than the other two: a server without it counts as no texts.
     */
    fun parse(body: String?): UnreadCounts? {
        val counts = HubResponses.parse(body)?.get("counts")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
        val texts = if (counts.has("texts")) counts.count("texts") ?: return null else 0
        return UnreadCounts(counts.count("messages") ?: return null, counts.count("meetings") ?: return null, texts)
    }

    private fun JsonObject.count(name: String): Int? {
        val value = get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble ?: return null
        return if (value >= 0 && value == Math.floor(value) && value <= Int.MAX_VALUE) value.toInt() else null
    }
}

/** What a tab's badge shows. */
object BadgeText {
    /** The most a badge spells out; more reads "99+". */
    const val MAX = 99

    /** Null for no badge (nothing unread), else the number, "99+" past [MAX]. */
    fun of(count: Int): String? = when {
        count <= 0 -> null
        count > MAX -> "$MAX+"
        else -> count.toString()
    }
}

/** The server's unread counts (`GET /api/counts`). */
fun interface CountsApi {
    suspend fun counts(session: AppSession): HubResult<UnreadCounts>
}

class HttpCountsApi(baseUrl: String, isOnline: () -> Boolean) : CountsApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun counts(session: AppSession): HubResult<UnreadCounts> =
        http.request("GET", "/api/counts", session, read = CountsParser::parse)
}

/**
 * The counts behind the tab badges. The server is the only source: they refresh when a notification push arrives,
 * when the app comes to the front, and after the owner reads a message or decides on a hold. A failed refresh keeps
 * the last counts; signing out clears them.
 */
class UnreadCountsStore(
    private val scope: CoroutineScope,
    private val api: CountsApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
) {
    private val _counts = MutableStateFlow(UnreadCounts.NONE)
    val counts: StateFlow<UnreadCounts> = _counts.asStateFlow()
    private var job: Job? = null

    /** Asks the server again; a refresh already running is replaced, so the newest answer wins. */
    fun refresh() {
        val current = session()
        if (current == null) {
            clear()
            return
        }
        job?.cancel()
        job = scope.launch {
            when (val result = api.counts(current)) {
                is HubResult.Ok -> if (session()?.deviceId == current.deviceId) _counts.value = result.value
                is HubResult.Failed -> if (result.error == HubError.SessionRevoked) onSessionRevoked()
            }
        }
    }

    fun clear() {
        job?.cancel()
        _counts.value = UnreadCounts.NONE
    }
}
