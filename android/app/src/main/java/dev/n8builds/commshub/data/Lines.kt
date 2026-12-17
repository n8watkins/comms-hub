package dev.n8builds.commshub.data

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** The icon tiles the app carries for the account's lines. The server names a tile by its web address; the app draws its own copy. */
enum class LineIconSet { N8, TFP }

/**
 * One phone line of the account (`line` on every API item, and `GET /api/lines`). Only the last four digits of the
 * number ever reach the app. [name] is what the server shows for the line, as the business writes it.
 */
data class LineInfo(
    val id: String,
    val name: String,
    val numberLast4: String?,
    /** The tile to draw, or null for a line without an icon (its name is shown alone). */
    val icon: LineIconSet?,
    val isDefault: Boolean = false,
)

/** Reads the server's line JSON (worker/src/api/lines.ts, worker/src/lines.ts `ApiLine`). Pure, so it is unit tested. */
object LinesParser {

    /** The `line` of an item, or null when the item has none or it is not readable. */
    fun line(element: JsonElement?): LineInfo? {
        val obj = element?.takeIf(JsonElement::isJsonObject)?.asJsonObject ?: return null
        val id = obj.text("id")?.takeIf { ID.matches(it) } ?: return null
        val name = obj.text("name") ?: return null
        return LineInfo(
            id = id,
            name = name,
            numberLast4 = obj.text("numberLast4")?.takeIf { LAST4.matches(it) },
            icon = iconSet(obj.get("icon")),
            isDefault = obj.get("isDefault")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean ?: false,
        )
    }

    /** `GET /api/lines`: every line, default first. Null when the answer is not the expected shape. */
    fun list(body: String?): List<LineInfo>? {
        val array = HubResponses.parse(body)?.get("lines")?.takeIf(JsonElement::isJsonArray)?.asJsonArray ?: return null
        return array.mapNotNull { line(it) }
    }

    /** The tile a server icon (`{x1, x2, x3}` web addresses of `/brand/<set>-tile-<size>.png`) names, or null. */
    private fun iconSet(icon: JsonElement?): LineIconSet? {
        val url = icon?.takeIf(JsonElement::isJsonObject)?.asJsonObject?.text("x1") ?: return null
        val file = url.substringAfterLast('/')
        return when {
            file.startsWith("n8-tile-") -> LineIconSet.N8
            file.startsWith("tfp-tile-") -> LineIconSet.TFP
            else -> null
        }
    }

    private fun JsonObject.text(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotBlank() }

    private val ID = Regex("^[a-z0-9][a-z0-9-]{0,39}$")
    private val LAST4 = Regex("^\\d{4}$")
}

/**
 * When a line is shown. The server names the line on every item, but with one line there is nothing to tell apart,
 * so the app shows a line only while it knows of two or more.
 */
object LineVisibility {
    /** True when [line] should be drawn, given the lines the app knows ([known], from `GET /api/lines`). */
    fun show(line: LineInfo?, known: List<LineInfo>): Boolean = line != null && known.size >= 2

    /** True when the account has more than one line, so the "From" picker and the line filter make sense. */
    fun hasChoice(known: List<LineInfo>): Boolean = known.size >= 2

    /** The line a call screen names (the call's line, when known and worth showing), or null. */
    fun callLine(lineId: String?, known: List<LineInfo>): LineInfo? =
        known.firstOrNull { it.id == lineId }?.takeIf { show(it, known) }
}

/** The words that name a line, in one place so every screen says it the same way. */
object LineText {
    /** The line's name and the last four digits of its number: "techforpros.com 0188". */
    fun nameAndDigits(line: LineInfo): String = listOfNotNull(line.name, line.numberLast4).joinToString(" ")
}

/**
 * Which line a call goes out on. The server reads it from the `X-Hub-Line` header of the call; a call without
 * the header goes out on the line last called, else the default line (worker/README.md, "Which line a call goes out on").
 * Pure, so it is unit tested.
 */
object FromLine {
    const val HEADER = "X-Hub-Line"

    /**
     * The line the "From" picker starts on: the owner's last pick while it still exists, else the default line, else
     * the first. Null with fewer than two lines (nothing to pick).
     */
    fun selected(known: List<LineInfo>, picked: String?): LineInfo? {
        if (!LineVisibility.hasChoice(known)) return null
        return known.firstOrNull { it.id == picked } ?: known.firstOrNull { it.isDefault } ?: known.first()
    }

    /**
     * The line id to send as the call's header. [requested] is the line of the item the owner is calling back (the line
     * that call came in on), when there is one: it wins over the picker. Null with fewer than two lines, so a
     * single-line account sends no header and behaves exactly as before.
     *
     * [requested] is sent even when the app does not know it (the list may be newer than the app's copy of the lines):
     * the server is the one that says `refused:unknown_line`.
     */
    fun header(known: List<LineInfo>, picked: String?, requested: String?): String? {
        if (!LineVisibility.hasChoice(known)) return null
        return requested ?: selected(known, picked)?.id
    }
}

/** `GET /api/lines`. */
interface LinesApi {
    suspend fun lines(session: AppSession): HubResult<List<LineInfo>>
}

class HttpLinesApi(baseUrl: String, isOnline: () -> Boolean) : LinesApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun lines(session: AppSession): HubResult<List<LineInfo>> =
        http.request("GET", "/api/lines", session, read = LinesParser::list)
}

/** `GET /api/calls/ringing`: which line the call ringing now came in on, for a call woken by a push. */
interface RingingApi {
    /** The line id of the newest ringing call from [callerNumber] (E.164), or null when there is none or it has no line. */
    suspend fun lineOf(session: AppSession, callerNumber: String?): HubResult<String?>
}

object RingingParser {
    /** The line id of the newest ringing call from [callerNumber]; with no number, of the only ringing call. */
    fun lineOf(body: String?, callerNumber: String?): String? {
        val calls = HubResponses.parse(body)?.get("calls")?.takeIf(JsonElement::isJsonArray)?.asJsonArray ?: return null
        val objects = calls.mapNotNull { it.takeIf(JsonElement::isJsonObject)?.asJsonObject }
        val match = objects.firstOrNull { callerNumber != null && it.get("from")?.takeIf { f -> f.isJsonPrimitive }?.asString == callerNumber }
            ?: objects.singleOrNull()?.takeIf { callerNumber == null }
        return LinesParser.line(match?.get("line"))?.id
    }
}

class HttpRingingApi(baseUrl: String, isOnline: () -> Boolean) : RingingApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun lineOf(session: AppSession, callerNumber: String?): HubResult<String?> =
        when (val result = http.request("GET", "/api/calls/ringing", session) { body ->
            if (HubResponses.parse(body) == null) null else Optional(RingingParser.lineOf(body, callerNumber))
        }) {
            is HubResult.Ok -> HubResult.Ok(result.value.value)
            is HubResult.Failed -> result
        }

    private class Optional(val value: String?)
}

/**
 * Narrowing a list to one line (the filter button on Calls and Messages). Client-side, on each item's own `line`:
 * the server sends no other way to ask. Pure, so it is unit tested.
 */
object LineFilter {
    /**
     * The line id the filter really applies: [picked] while it is still one of the account's lines and the account has
     * two or more, else null, which is "All lines". A remembered line that has gone therefore shows everything again.
     */
    fun effective(known: List<LineInfo>, picked: String?): String? =
        picked?.takeIf { id -> LineVisibility.hasChoice(known) && known.any { it.id == id } }

    /** True when an item on [line] belongs in the list narrowed to [effectiveId] (null shows everything). */
    fun matches(line: LineInfo?, effectiveId: String?): Boolean = effectiveId == null || line?.id == effectiveId

    fun matches(item: CallItem, effectiveId: String?): Boolean = matches(item.line, effectiveId)
}
