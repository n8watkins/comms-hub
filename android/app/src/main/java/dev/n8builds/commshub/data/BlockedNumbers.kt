package dev.n8builds.commshub.data

import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** One number on the block list, as `GET /api/blocked` lists it. [note] is untrusted text: show it as plain text only. */
data class BlockedNumber(
    val number: String,
    val note: String?,
    /** An ISO-8601 instant: when the number was blocked. */
    val blockedAt: String?,
    /** The most recent call from the number, or null when it never called. */
    val lastCallAt: String?,
    val calls: Int,
)

/** Reads the block list JSON (worker/src/api/blocks.ts). Pure, so it is unit tested. */
object BlockedNumbersParser {

    /** Newest first, as the server sends it. A row the app cannot read is dropped, not fatal. */
    fun list(body: String?): List<BlockedNumber>? {
        val array = HubResponses.parse(body)?.get("blocked")?.takeIf { it.isJsonArray }?.asJsonArray ?: return null
        return array.mapNotNull { element -> element.takeIf { it.isJsonObject }?.asJsonObject?.let(::entry) }
    }

    fun entry(obj: JsonObject): BlockedNumber? {
        val number = obj.text("number")?.takeIf { E164.matches(it) } ?: return null
        return BlockedNumber(
            number = number,
            note = obj.text("note"),
            blockedAt = obj.text("createdAt"),
            lastCallAt = obj.text("lastCallAt"),
            calls = obj.get("calls")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt?.coerceAtLeast(0) ?: 0,
        )
    }

    private fun JsonObject.text(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotBlank() }

    private val E164 = Regex("^\\+[1-9][0-9]{6,14}$")
}

/** `GET /api/blocked`: the block list. Unblocking goes through [BlockListApi]. */
interface BlockedNumbersApi {
    suspend fun list(session: AppSession): HubResult<List<BlockedNumber>>
}

class HttpBlockedNumbersApi(baseUrl: String, isOnline: () -> Boolean) : BlockedNumbersApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun list(session: AppSession): HubResult<List<BlockedNumber>> =
        http.request("GET", "/api/blocked", session, read = BlockedNumbersParser::list)
}
