package dev.n8builds.commshub.data

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** One stretch of the day when calls ring the owner: minutes after midnight, Los Angeles time. [end] 1440 is the end of the day. */
data class RingWindow(val start: Int, val end: Int) {
    companion object {
        const val DAY_MINUTES = 24 * 60
    }
}

/**
 * The owner's ringing hours as the server holds them (`/api/settings/ringing`). [days] has seven lists, Monday
 * first. [message] is the server's own sentence for "what a call does right now", ready to show.
 */
data class RingHours(
    val takeAll: Boolean,
    val days: List<List<RingWindow>>,
    /** False while nothing was saved: [days] then show the server's own quiet hours as a starting point. */
    val saved: Boolean,
    val ringsNow: Boolean,
    val message: String,
)

/** Reads and writes the server's ringing hours JSON (worker/src/api/settings.ts). Pure, so it is unit tested. */
object RingHoursJson {

    fun read(body: String?): RingHours? {
        val root = HubResponses.parse(body) ?: return null
        val takeAll = root.bool("takeAll") ?: return null
        val days = root.get("days")?.takeIf(JsonElement::isJsonArray)?.asJsonArray?.let(::days) ?: return null
        return RingHours(
            takeAll = takeAll,
            days = days,
            saved = root.bool("saved") ?: false,
            ringsNow = root.bool("ringsNow") ?: return null,
            message = root.get("message")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString.orEmpty(),
        )
    }

    /** The PUT body. */
    fun body(takeAll: Boolean, days: List<List<RingWindow>>): String {
        val array = JsonArray()
        days.forEach { day ->
            val list = JsonArray()
            day.forEach { w -> list.add(JsonObject().apply { addProperty("start", w.start); addProperty("end", w.end) }) }
            array.add(list)
        }
        return JsonObject().apply {
            addProperty("takeAll", takeAll)
            add("days", array)
        }.toString()
    }

    private fun days(array: JsonArray): List<List<RingWindow>>? {
        if (array.size() != 7) return null
        return array.map { day ->
            val list = day.takeIf(JsonElement::isJsonArray)?.asJsonArray ?: return null
            list.map { w ->
                val obj = w.takeIf(JsonElement::isJsonObject)?.asJsonObject ?: return null
                RingWindow(obj.int("start") ?: return null, obj.int("end") ?: return null)
            }
        }
    }

    private fun JsonObject.bool(name: String): Boolean? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean

    private fun JsonObject.int(name: String): Int? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble?.takeIf { it % 1.0 == 0.0 }?.toInt()
}

/** The ringing hours routes the app uses. */
interface RingHoursApi {
    /** `GET /api/settings/ringing`. */
    suspend fun get(session: AppSession): HubResult<RingHours>

    /** `PUT /api/settings/ringing`: the server's answer is the stored value; a refusal leaves the stored value as it was. */
    suspend fun put(session: AppSession, takeAll: Boolean, days: List<List<RingWindow>>): HubResult<RingHours>
}

class HttpRingHoursApi(baseUrl: String, isOnline: () -> Boolean) : RingHoursApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun get(session: AppSession): HubResult<RingHours> =
        http.request("GET", PATH, session, read = RingHoursJson::read)

    override suspend fun put(session: AppSession, takeAll: Boolean, days: List<List<RingWindow>>): HubResult<RingHours> =
        http.request("PUT", PATH, session, jsonBody = RingHoursJson.body(takeAll, days), read = RingHoursJson::read)

    private companion object {
        const val PATH = "/api/settings/ringing"
    }
}
