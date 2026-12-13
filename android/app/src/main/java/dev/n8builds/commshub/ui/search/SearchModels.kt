package dev.n8builds.commshub.ui.search

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.OwnerHttp
import dev.n8builds.commshub.data.TextingParser
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import java.net.URLEncoder

/** What kind of call a search result is (the Worker's `kind`). */
enum class SearchKind { RECEPTIONIST, VOICEMAIL, ANSWERED, MISSED, OUTGOING, BLOCKED, OTHER, TEXT }

/** Where the first match was found (the Worker's `matched`). */
enum class SearchWhere { NAME, NUMBER, SUMMARY, CONVERSATION, VOICEMAIL, OTHER, TEXT }

/** A short text around the match; [start] until [end] (exclusive) is the matched range, in characters of [text]. */
data class SearchSnippet(val text: String, val start: Int, val end: Int)

/** One call that matched. Every text is untrusted caller text: show it as plain text only. */
data class SearchHit(
    val id: String,
    val who: String,
    /** An ISO-8601 instant, as the server sends it. */
    val startedAt: String,
    val kind: SearchKind,
    val where: SearchWhere,
    val snippet: SearchSnippet,
    /** For a text ([kind] TEXT): the conversation's number, which a tap opens. Null for a call. */
    val number: String? = null,
)

data class SearchPage(val hits: List<SearchHit>, val nextCursor: String?)

/** Which results show. Pure, so it is unit tested. */
object SearchVisibility {
    /** Texts show only while texting is on (a server that still sent one after switching off is not believed). */
    fun visible(hits: List<SearchHit>, texting: Boolean): List<SearchHit> =
        if (texting) hits else hits.filter { it.kind != SearchKind.TEXT }
}

/** Reads the server's search JSON (worker/src/api/search.ts). Pure, so it is unit tested. */
object SearchParser {

    fun page(body: String?): SearchPage? {
        val root = HubResponses.parse(body) ?: return null
        val array = root.get("results")?.takeIf(JsonElement::isJsonArray)?.asJsonArray ?: return null
        // A row the app cannot read is dropped, not fatal: one odd result must not blank the list.
        val hits = array.mapNotNull { element -> element.takeIf { it.isJsonObject }?.asJsonObject?.let(::hit) }
        val cursor = root.text("nextCursor")?.takeIf { CURSOR.matches(it) }
        return SearchPage(hits, cursor)
    }

    fun hit(obj: JsonObject): SearchHit? {
        val isText = obj.text("kind") == "text"
        val id = obj.text("id")?.takeIf { if (isText) TextingParser.isTextId(it) else CALL_ID.matches(it) } ?: return null
        // A text opens its conversation, so one without a readable number is of no use.
        val number = if (isText) obj.text("number")?.takeIf(TextingParser::isPartyNumber) ?: return null else null
        val startedAt = obj.text("when")?.takeIf { it.isNotBlank() } ?: return null
        val snippetObject = obj.get("snippet")?.takeIf(JsonElement::isJsonObject)?.asJsonObject ?: return null
        val text = snippetObject.text("text") ?: return null
        val start = snippetObject.int("start") ?: 0
        val end = snippetObject.int("end") ?: start
        return SearchHit(
            id = id,
            who = obj.text("who")?.takeIf { it.isNotBlank() } ?: "",
            startedAt = startedAt,
            number = number,
            kind = when (obj.text("kind")) {
                "text" -> SearchKind.TEXT
                "receptionist" -> SearchKind.RECEPTIONIST
                "voicemail" -> SearchKind.VOICEMAIL
                "answered" -> SearchKind.ANSWERED
                "missed" -> SearchKind.MISSED
                "outgoing" -> SearchKind.OUTGOING
                "blocked" -> SearchKind.BLOCKED
                else -> SearchKind.OTHER
            },
            where = when (obj.text("matched")) {
                "name" -> SearchWhere.NAME
                "number" -> SearchWhere.NUMBER
                "summary" -> SearchWhere.SUMMARY
                "conversation" -> SearchWhere.CONVERSATION
                "voicemail" -> SearchWhere.VOICEMAIL
                "text" -> SearchWhere.TEXT
                else -> SearchWhere.OTHER
            },
            snippet = SearchSnippet(text, start, end),
        )
    }

    private fun JsonObject.text(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.int(name: String): Int? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt

    private val CALL_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
    private val CURSOR = Regex("^[A-Za-z0-9_-]{1,300}$")
}

/** What the search screen asks of the owner API. Nothing it sends or gets back is kept or logged. */
interface SearchApi {
    /** `GET /api/search?q=`: calls that match [query], newest first; [cursor] continues a page. */
    suspend fun search(session: AppSession, query: String, cursor: String? = null): HubResult<SearchPage>
}

class HttpSearchApi(baseUrl: String, isOnline: () -> Boolean) : SearchApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun search(session: AppSession, query: String, cursor: String?): HubResult<SearchPage> =
        http.request("GET", SearchRequests.path(query, cursor), session, read = SearchParser::page)
}

object SearchRequests {
    const val PAGE_SIZE = 20

    fun path(query: String, cursor: String?): String {
        val text = URLEncoder.encode(SearchQuery.normalize(query), "UTF-8")
        val after = if (cursor == null) "" else "&cursor=" + URLEncoder.encode(cursor, "UTF-8")
        return "/api/search?q=$text&limit=$PAGE_SIZE$after"
    }
}
