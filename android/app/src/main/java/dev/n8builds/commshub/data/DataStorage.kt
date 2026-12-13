package dev.n8builds.commshub.data

import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import java.net.URLEncoder

/**
 * How long the server keeps recordings and transcripts (`/api/settings/retention`, worker/src/retention.ts). [id] is the
 * word the server stores; [FOREVER] is also what an owner who never chose has: then nothing is ever deleted.
 */
enum class RetentionPeriod(val id: String) {
    DAYS_30("30d"),
    DAYS_90("90d"),
    MONTHS_6("6m"),
    YEAR_1("1y"),
    YEARS_2("2y"),
    FOREVER("forever"),
    ;

    companion object {
        fun of(id: String?): RetentionPeriod? = entries.firstOrNull { it.id == id }
    }
}

/** The owner's two periods, whether he ever chose, and the server's suggestion. */
data class RetentionSettings(
    val recordings: RetentionPeriod,
    val transcripts: RetentionPeriod,
    /** False until the owner saved a choice; the server deletes nothing he can see until then. */
    val chosen: Boolean,
    val recommendedRecordings: RetentionPeriod = RetentionPeriod.DAYS_90,
    val recommendedTranscripts: RetentionPeriod = RetentionPeriod.YEAR_1,
)

/** What `GET /api/storage` measured. Sizes in bytes; times as ISO-8601 instants. */
data class StorageUse(
    /** D1's own size of the database, or null when the server could not tell. */
    val databaseBytes: Long?,
    /** What the nightly backup can copy at most (20 MB). */
    val backupLimitBytes: Long,
    /** The server says the database is past 70% of [backupLimitBytes]. */
    val attention: Boolean,
    val calls: Int,
    val recordings: Int,
    val recordingBytes: Long,
    val transcripts: Int,
    /** The oldest call kept, or null when there are none. */
    val oldest: String?,
)

/** What a choice would remove, counted by the server with the cleanup's own rules. */
data class RetentionPreview(val recordings: Int, val recordingBytes: Long, val transcripts: Int)

/** What "delete this person's data" removed. [done] false: the person has more calls; ask again to continue. */
data class PersonDeletion(
    val calls: Int,
    val recordings: Int,
    val transcripts: Int,
    val texts: Int,
    val meetings: Int,
    val upcomingMeetingsKept: Int,
    val done: Boolean,
)

/** Reads the retention, storage and person-delete answers. Pure, so it is unit tested. */
object DataStorageParser {

    fun retention(body: String?): RetentionSettings? {
        val obj = HubResponses.parse(body)?.obj("retention") ?: return null
        val recommended = obj.obj("recommended")
        return RetentionSettings(
            recordings = RetentionPeriod.of(obj.text("recordings")) ?: return null,
            transcripts = RetentionPeriod.of(obj.text("transcripts")) ?: return null,
            chosen = obj.bool("chosen") ?: return null,
            recommendedRecordings = RetentionPeriod.of(recommended?.text("recordings")) ?: RetentionPeriod.DAYS_90,
            recommendedTranscripts = RetentionPeriod.of(recommended?.text("transcripts")) ?: RetentionPeriod.YEAR_1,
        )
    }

    fun storage(body: String?): StorageUse? {
        val obj = HubResponses.parse(body)?.obj("storage") ?: return null
        val database = obj.obj("database") ?: return null
        val calls = obj.obj("calls") ?: return null
        val recordings = obj.obj("recordings") ?: return null
        val transcripts = obj.obj("transcripts") ?: return null
        return StorageUse(
            databaseBytes = database.long("bytes"),
            backupLimitBytes = database.long("backupLimitBytes")?.takeIf { it > 0 } ?: return null,
            attention = database.bool("attention") ?: false,
            calls = calls.int("count") ?: 0,
            recordings = recordings.int("count") ?: 0,
            recordingBytes = recordings.long("bytes") ?: 0,
            transcripts = transcripts.int("count") ?: 0,
            oldest = calls.text("oldest"),
        )
    }

    fun preview(body: String?): RetentionPreview? {
        val obj = HubResponses.parse(body)?.obj("preview") ?: return null
        val recordings = obj.obj("recordings") ?: return null
        val transcripts = obj.obj("transcripts") ?: return null
        return RetentionPreview(
            recordings = recordings.int("count") ?: return null,
            recordingBytes = recordings.long("bytes") ?: 0,
            transcripts = transcripts.int("count") ?: return null,
        )
    }

    fun deletion(body: String?): PersonDeletion? {
        val obj = HubResponses.parse(body)?.obj("deletion") ?: return null
        val removed = obj.obj("removed") ?: return null
        return PersonDeletion(
            calls = removed.int("calls") ?: 0,
            recordings = removed.int("recordings") ?: 0,
            transcripts = removed.int("transcripts") ?: 0,
            texts = removed.int("texts") ?: 0,
            meetings = removed.int("meetings") ?: 0,
            upcomingMeetingsKept = obj.obj("kept")?.int("upcomingMeetings") ?: 0,
            done = obj.bool("done") ?: return null,
        )
    }

    /** The body of `PUT /api/settings/retention`. */
    fun saveBody(recordings: RetentionPeriod, transcripts: RetentionPeriod): String =
        HubResponses.json(mapOf("recordings" to recordings.id, "transcripts" to transcripts.id))

    private fun JsonObject.obj(name: String): JsonObject? = get(name)?.takeIf { it.isJsonObject }?.asJsonObject

    private fun JsonObject.text(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotBlank() }

    private fun JsonObject.bool(name: String): Boolean? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean

    private fun JsonObject.long(name: String): Long? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong?.coerceAtLeast(0)

    private fun JsonObject.int(name: String): Int? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt?.coerceAtLeast(0)
}

/** Retention, storage use and deleting one person's data, on the owner API. */
interface DataStorageApi {
    suspend fun retention(session: AppSession): HubResult<RetentionSettings>
    suspend fun saveRetention(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionSettings>
    suspend fun preview(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionPreview>
    suspend fun storage(session: AppSession): HubResult<StorageUse>
    suspend fun deletePerson(session: AppSession, number: String): HubResult<PersonDeletion>
}

class HttpDataStorageApi(baseUrl: String, isOnline: () -> Boolean) : DataStorageApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun retention(session: AppSession): HubResult<RetentionSettings> =
        http.request("GET", "/api/settings/retention", session, read = DataStorageParser::retention)

    override suspend fun saveRetention(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionSettings> =
        http.request("PUT", "/api/settings/retention", session, DataStorageParser.saveBody(recordings, transcripts), DataStorageParser::retention)

    override suspend fun preview(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionPreview> =
        http.request("GET", "/api/settings/retention/preview?recordings=${recordings.id}&transcripts=${transcripts.id}", session, read = DataStorageParser::preview)

    override suspend fun storage(session: AppSession): HubResult<StorageUse> =
        http.request("GET", "/api/storage", session, read = DataStorageParser::storage)

    override suspend fun deletePerson(session: AppSession, number: String): HubResult<PersonDeletion> =
        http.request(
            "POST",
            "/api/people/${URLEncoder.encode(number, "UTF-8")}/delete",
            session,
            HubResponses.json(mapOf("confirm" to number)),
            DataStorageParser::deletion,
        )
}
