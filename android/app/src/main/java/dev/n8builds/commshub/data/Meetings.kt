package dev.n8builds.commshub.data

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** Where a meeting stands. The app lists only the first two; the others can show on a call's detail. */
enum class MeetingStatus { PENDING, CONFIRMED, OTHER }

enum class MeetingKind { CALL, IN_PERSON, OTHER }

/**
 * One meeting or call the receptionist booked (or is holding for the owner's OK), as `GET /api/bookings?upcoming=1`
 * and a call's `booking` field send it. The guest's email address never reaches the app. Every text is untrusted
 * caller text: show it as plain text only.
 */
data class Meeting(
    val id: String,
    val status: MeetingStatus,
    val kind: MeetingKind,
    /** An ISO-8601 instant; null while no time is set. */
    val startsAt: String?,
    val endsAt: String?,
    val guestName: String,
    val reason: String?,
    /** The call that produced it (its session id), when the server knows it. */
    val callId: String?,
    /** The guest's number in E.164 when the server has it; what the call button dials. */
    val callerNumber: String?,
    /** The line the guest called; null when the server did not say. Shown only with two or more lines. */
    val line: LineInfo? = null,
)

/** Reads the server's bookings JSON (worker/src/api/meetings.ts). Pure, so it is unit tested. */
object MeetingsParser {

    fun list(body: String?): List<Meeting>? {
        val array = HubResponses.parse(body)?.get("bookings")?.takeIf(JsonElement::isJsonArray)?.asJsonArray ?: return null
        // A row the app cannot read is dropped, not fatal.
        return array.mapNotNull { it.takeIf(JsonElement::isJsonObject)?.asJsonObject?.let(::meeting) }
    }

    /** The answer of a confirm or decline: `{booking: {...}}`. */
    fun decided(body: String?): Meeting? =
        HubResponses.parse(body)?.get("booking")?.takeIf(JsonElement::isJsonObject)?.asJsonObject?.let(::meeting)

    fun meeting(obj: JsonObject): Meeting? {
        val id = obj.text("id")?.takeIf { ID.matches(it) } ?: return null
        return Meeting(
            id = id,
            status = when (obj.text("status")) {
                "pending" -> MeetingStatus.PENDING
                "confirmed" -> MeetingStatus.CONFIRMED
                else -> MeetingStatus.OTHER
            },
            kind = when (obj.text("kind")) {
                "call" -> MeetingKind.CALL
                "in_person" -> MeetingKind.IN_PERSON
                else -> MeetingKind.OTHER
            },
            startsAt = obj.text("startsAt"),
            endsAt = obj.text("endsAt"),
            guestName = obj.text("guestName") ?: "",
            reason = obj.text("reason"),
            callId = obj.text("callId")?.takeIf { SESSION_ID.matches(it) },
            callerNumber = obj.text("callerNumber")?.takeIf { E164.matches(it) },
            line = LinesParser.line(obj.get("line")),
        )
    }

    private fun JsonObject.text(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotBlank() }

    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val SESSION_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
    private val E164 = Regex("^\\+[1-9]\\d{6,14}$")
}

/** The bookings routes the app uses: the upcoming list, and the owner's decision on a hold. */
interface MeetingsApi {
    /** `GET /api/bookings?upcoming=1`: holds waiting for the owner and confirmed meetings still to come, soonest first. */
    suspend fun upcoming(session: AppSession): HubResult<List<Meeting>>

    /** `POST /api/bookings/:id/confirm`: the same action as the Confirm link in the summary email; the server invites the guest. */
    suspend fun confirm(session: AppSession, id: String): HubResult<Meeting>

    /** `POST /api/bookings/:id/decline`: releases the hold. */
    suspend fun decline(session: AppSession, id: String): HubResult<Meeting>
}

class HttpMeetingsApi(baseUrl: String, isOnline: () -> Boolean) : MeetingsApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun upcoming(session: AppSession): HubResult<List<Meeting>> =
        http.request("GET", "/api/bookings?upcoming=1", session, read = MeetingsParser::list)

    override suspend fun confirm(session: AppSession, id: String): HubResult<Meeting> = decide(session, id, "confirm")

    override suspend fun decline(session: AppSession, id: String): HubResult<Meeting> = decide(session, id, "decline")

    private suspend fun decide(session: AppSession, id: String, action: String): HubResult<Meeting> =
        http.request("POST", "/api/bookings/${java.net.URLEncoder.encode(id, "UTF-8")}/$action", session, read = MeetingsParser::decided)
}
