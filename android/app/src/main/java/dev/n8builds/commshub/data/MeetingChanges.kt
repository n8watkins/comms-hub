package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/**
 * What the server answered when the owner cancelled or moved a confirmed meeting: the meeting as it now stands and
 * the sentence to show about the caller. The server never contacts the caller from these routes.
 */
data class MeetingChange(val meeting: Meeting, val callerNotice: String?)

/** Reads the answer of cancel and reschedule: `{booking, callerNotice}`. Pure, so it is unit tested. */
object MeetingChangeParser {
    fun changed(body: String?): MeetingChange? {
        val root = HubResponses.parse(body) ?: return null
        val booking = root.get("booking")?.takeIf { it.isJsonObject }?.asJsonObject?.let(MeetingsParser::meeting) ?: return null
        val notice = root.get("callerNotice")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.trim()?.takeIf { it.isNotEmpty() }
        return MeetingChange(booking, notice)
    }

    /** The JSON body of a reschedule: `{"startsAt": "<ISO-8601 instant>"}`. */
    fun rescheduleBody(startsAt: String): String =
        com.google.gson.JsonObject().apply { addProperty("startsAt", startsAt) }.toString()
}

/** The two bookings routes that change a confirmed meeting. */
interface MeetingChangesApi {
    /** `POST /api/bookings/:id/cancel`: deletes the calendar event and marks the meeting cancelled. */
    suspend fun cancel(session: AppSession, id: String): HubResult<MeetingChange>

    /** `POST /api/bookings/:id/reschedule`: moves the meeting to [startsAt] (an ISO-8601 instant), same length. */
    suspend fun reschedule(session: AppSession, id: String, startsAt: String): HubResult<MeetingChange>
}

class HttpMeetingChangesApi(baseUrl: String, isOnline: () -> Boolean) : MeetingChangesApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun cancel(session: AppSession, id: String): HubResult<MeetingChange> =
        http.request("POST", path(id, "cancel"), session, read = MeetingChangeParser::changed)

    override suspend fun reschedule(session: AppSession, id: String, startsAt: String): HubResult<MeetingChange> =
        http.request("POST", path(id, "reschedule"), session, jsonBody = MeetingChangeParser.rescheduleBody(startsAt), read = MeetingChangeParser::changed)

    private fun path(id: String, action: String) = "/api/bookings/${java.net.URLEncoder.encode(id, "UTF-8")}/$action"
}
