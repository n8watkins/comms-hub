package dev.n8builds.commshub.data

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** One stretch of a day: minutes after midnight, Los Angeles time. [end] 1440 is the end of the day. */
data class RingWindow(val start: Int, val end: Int) {
    companion object {
        const val DAY_MINUTES = 24 * 60
    }
}

/**
 * One named schedule of when calls ring the owner, as the server keeps it (worker/src/ringhours.ts). [days] are the
 * days it starts on, 0 Monday to 6 Sunday, sorted. [start] is 0 to 1439 and [end] 1 to 1440, minutes after midnight in
 * Los Angeles; an [end] at or before [start] runs past midnight into the next day.
 */
data class RingSchedule(
    val id: String,
    val name: String,
    val days: List<Int>,
    val start: Int,
    val end: Int,
    val enabled: Boolean,
) {
    /** True when the schedule runs past midnight into the next day. */
    val crossesMidnight: Boolean get() = end <= start

    companion object {
        const val MAX_NAME_LENGTH = 40
        const val MAX_SCHEDULES = 28
        const val DAYS = 7
    }
}

/**
 * The owner's ringing hours as the server holds them (`/api/settings/ringing`). [message] is the server's own
 * sentence for "what a call does right now", ready to show.
 */
data class RingHours(
    val takeAll: Boolean,
    val schedules: List<RingSchedule>,
    /** False while nothing was saved: [schedules] then hold one suggestion built from the server's quiet hours. */
    val saved: Boolean,
    val ringsNow: Boolean,
    val message: String,
)

/** Reads and writes the server's ringing hours JSON (worker/src/api/settings.ts). Pure, so it is unit tested. */
object RingHoursJson {

    fun read(body: String?): RingHours? {
        val root = HubResponses.parse(body) ?: return null
        val takeAll = root.bool("takeAll") ?: return null
        val schedules = when (val list = root.get("schedules")) {
            null -> root.get("days")?.takeIf(JsonElement::isJsonArray)?.asJsonArray?.let(::days)?.let(::schedulesFromDays)
            else -> list.takeIf(JsonElement::isJsonArray)?.asJsonArray?.let(::schedules)
        } ?: return null
        return RingHours(
            takeAll = takeAll,
            schedules = schedules,
            saved = root.bool("saved") ?: false,
            ringsNow = root.bool("ringsNow") ?: return null,
            message = root.get("message")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString.orEmpty(),
        )
    }

    /** The PUT body. */
    fun body(takeAll: Boolean, schedules: List<RingSchedule>): String {
        val array = JsonArray()
        schedules.forEach { s ->
            array.add(
                JsonObject().apply {
                    addProperty("id", s.id)
                    addProperty("name", s.name)
                    add("days", JsonArray().apply { s.days.forEach(::add) })
                    addProperty("start", s.start)
                    addProperty("end", s.end)
                    addProperty("enabled", s.enabled)
                },
            )
        }
        return JsonObject().apply {
            addProperty("takeAll", takeAll)
            add("schedules", array)
        }.toString()
    }

    /**
     * An answer from a server older than schedules: seven lists of windows become one schedule per distinct window,
     * the same way the server turns an older saved row into schedules.
     */
    fun schedulesFromDays(days: List<List<RingWindow>>): List<RingSchedule> {
        val groups = LinkedHashMap<RingWindow, MutableList<Int>>()
        days.forEachIndexed { day, windows -> windows.forEach { groups.getOrPut(it) { mutableListOf() } += day } }
        val sorted = groups.entries.sortedWith(compareBy({ it.key.start }, { it.key.end }))
        return sorted.mapIndexed { i, (window, onDays) ->
            RingSchedule(
                id = "s${i + 1}",
                name = if (sorted.size == 1) "Ring me" else "Hours ${i + 1}",
                days = onDays,
                start = window.start,
                end = window.end,
                enabled = true,
            )
        }
    }

    private fun schedules(array: JsonArray): List<RingSchedule>? = array.map { element ->
        val obj = element.takeIf(JsonElement::isJsonObject)?.asJsonObject ?: return null
        val days = obj.get("days")?.takeIf(JsonElement::isJsonArray)?.asJsonArray ?: return null
        RingSchedule(
            id = obj.string("id") ?: return null,
            name = obj.string("name") ?: return null,
            days = days.map { d -> d.intOrNull()?.takeIf { it in 0 until RingSchedule.DAYS } ?: return null }.distinct().sorted(),
            start = obj.int("start") ?: return null,
            end = obj.int("end") ?: return null,
            enabled = obj.bool("enabled") ?: return null,
        )
    }

    private fun days(array: JsonArray): List<List<RingWindow>>? {
        if (array.size() != RingSchedule.DAYS) return null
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

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.int(name: String): Int? = get(name)?.intOrNull()

    private fun JsonElement.intOrNull(): Int? =
        takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble?.takeIf { it % 1.0 == 0.0 }?.toInt()
}

/** The ringing hours routes the app uses. */
interface RingHoursApi {
    /** `GET /api/settings/ringing`. */
    suspend fun get(session: AppSession): HubResult<RingHours>

    /** `PUT /api/settings/ringing`: the server's answer is the stored value; a refusal leaves the stored value as it was. */
    suspend fun put(session: AppSession, takeAll: Boolean, schedules: List<RingSchedule>): HubResult<RingHours>
}

class HttpRingHoursApi(baseUrl: String, isOnline: () -> Boolean) : RingHoursApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun get(session: AppSession): HubResult<RingHours> =
        http.request("GET", PATH, session, read = RingHoursJson::read)

    override suspend fun put(session: AppSession, takeAll: Boolean, schedules: List<RingSchedule>): HubResult<RingHours> =
        http.request("PUT", PATH, session, jsonBody = RingHoursJson.body(takeAll, schedules), read = RingHoursJson::read)

    private companion object {
        const val PATH = "/api/settings/ringing"
    }
}
