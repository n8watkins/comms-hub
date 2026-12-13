package dev.n8builds.commshub.data

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import java.net.URLEncoder

// The texting and person-history routes of the owner API, as docs/texting-api.md describes them. Every text is the
// texter's own words: the screens show it as plain text only, with its line breaks. Nothing here is logged or kept.

enum class TextDirection { INCOMING, OUTGOING }

/** Where a text is: `received` for every incoming one; an outgoing one moves from sending to delivered or failed. */
enum class TextStatus {
    RECEIVED,

    /** Not confirmed by Telnyx yet. */
    SENDING,

    /** Telnyx took it. */
    QUEUED,

    /** Telnyx handed it to the carrier. */
    SENT,
    DELIVERED,
    FAILED,

    /** The carrier never confirmed delivery: it may or may not have arrived. */
    UNCONFIRMED,

    /** A status this version of the app does not know. */
    OTHER,
}

/** Telnyx's code and reason for a failed or unconfirmed outgoing text. */
data class TextError(val code: String, val message: String)

/** The pictures of a picture message: only how many and their types (the pictures are never served). */
data class TextMedia(val count: Int, val types: List<String>)

data class TextMessage(
    /** `t_` and 32 hex characters. */
    val id: String,
    val direction: TextDirection,
    /** The other party: E.164, or a short code's digits. */
    val number: String,
    /** The words ("Picture message" for pictures without words). */
    val text: String,
    val media: TextMedia?,
    val status: TextStatus,
    val error: TextError?,
    /** When it arrived or was sent, an ISO-8601 instant. */
    val at: String,
    val sentAt: String?,
    val deliveredAt: String?,
    val parts: Int?,
    /** False only for an incoming text the owner has not opened. */
    val read: Boolean,
)

/** The owner's Google contact for a number. */
data class PersonContact(val name: String, val organization: String?, val personal: Boolean)

/** One person's texts as a row of the conversations list (or the head of one conversation, without [lastMessage]). */
data class Conversation(
    val number: String,
    val name: String?,
    val contact: PersonContact?,
    val lastMessage: TextMessage?,
    val unread: Int,
    /** The person texted STOP: they cannot be texted until they text START. */
    val optedOut: Boolean,
    val blocked: Boolean,
)

data class ConversationPage(val conversations: List<Conversation>, val nextCursor: String?)

/** One conversation: its head and a page of its texts, newest first. */
data class ConversationThread(val conversation: Conversation, val messages: List<TextMessage>, val nextCursor: String?)

/** Who a person history is about. [optedOut] is null while texting is off. */
data class Person(
    val number: String,
    val name: String?,
    val contact: PersonContact?,
    val blocked: Boolean,
    val optedOut: Boolean?,
)

/** A call as the person history shows it: enough for one compact entry; its id opens the call screen. */
data class HistoryCall(
    val id: String,
    val kind: CallKind,
    val outgoing: Boolean,
    val durationSecs: Int?,
    /** The receptionist's one-line summary, or null. */
    val summary: String?,
)

/** One item of a person history: a call or a text. [key] is unique across both kinds. */
sealed interface HistoryItem {
    val at: String
    val key: String

    data class Call(override val at: String, val call: HistoryCall) : HistoryItem {
        override val key: String get() = "call:${call.id}"
    }

    data class Text(override val at: String, val text: TextMessage) : HistoryItem {
        override val key: String get() = "text:${text.id}"
    }
}

/** A page of everything with one person, newest first. [texting] says whether texts are part of the feed. */
data class PersonHistory(val person: Person, val texting: Boolean, val items: List<HistoryItem>, val nextCursor: String?)

/** What the server did with a text the owner sent. */
sealed interface SendAnswer {
    /** Sent to Telnyx (or, [replayed], sent before under the same key: this is that text as it is now). */
    data class Sent(val text: TextMessage, val replayed: Boolean) : SendAnswer

    /** The server answered with a refusal; [text] is the stored text when the refusal carries one. */
    data class Refused(val status: Int, val code: String, val message: String?, val text: TextMessage?) : SendAnswer
}

/** Reads the texting and person-history JSON (docs/texting-api.md). Pure, so it is unit tested. */
object TextingParser {

    fun text(obj: JsonObject): TextMessage? {
        val id = obj.string("id")?.takeIf { TEXT_ID.matches(it) } ?: return null
        val direction = when (obj.string("direction")) {
            "incoming" -> TextDirection.INCOMING
            "outgoing" -> TextDirection.OUTGOING
            else -> return null
        }
        val number = obj.string("number")?.takeIf(::isPartyNumber) ?: return null
        val at = obj.string("at")?.takeIf { it.isNotBlank() } ?: return null
        val status = when (obj.string("status")) {
            "received" -> TextStatus.RECEIVED
            "sending" -> TextStatus.SENDING
            "queued" -> TextStatus.QUEUED
            "sent" -> TextStatus.SENT
            "delivered" -> TextStatus.DELIVERED
            "failed" -> TextStatus.FAILED
            "unconfirmed" -> TextStatus.UNCONFIRMED
            else -> TextStatus.OTHER
        }
        return TextMessage(
            id = id,
            direction = direction,
            number = number,
            text = obj.string("text").orEmpty(),
            media = obj.objectOrNull("media")?.let { media ->
                val count = media.int("count")?.takeIf { it > 0 } ?: return@let null
                TextMedia(count, media.arrayOrNull("types")?.mapNotNull { t -> t.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString }.orEmpty())
            },
            status = status,
            error = obj.objectOrNull("error")?.let { error ->
                TextError(error.string("code").orEmpty(), error.string("message")?.takeIf { it.isNotBlank() } ?: return@let null)
            },
            at = at,
            sentAt = obj.string("sentAt")?.takeIf { it.isNotBlank() },
            deliveredAt = obj.string("deliveredAt")?.takeIf { it.isNotBlank() },
            parts = obj.int("parts")?.takeIf { it > 0 },
            // A missing flag counts as read, so an odd answer never makes a text look new.
            read = obj.bool("read") ?: true,
        )
    }

    fun contact(obj: JsonObject?): PersonContact? {
        val name = obj?.string("name")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return PersonContact(name, obj.string("organization")?.trim()?.takeIf { it.isNotEmpty() }, obj.bool("personal") ?: false)
    }

    fun conversation(obj: JsonObject): Conversation? {
        val number = obj.string("number")?.takeIf(::isPartyNumber) ?: return null
        val contact = contact(obj.objectOrNull("contact"))
        return Conversation(
            number = number,
            name = obj.string("name")?.trim()?.takeIf { it.isNotEmpty() } ?: contact?.name,
            contact = contact,
            lastMessage = obj.objectOrNull("lastMessage")?.let(::text),
            unread = obj.int("unread")?.coerceAtLeast(0) ?: 0,
            optedOut = obj.bool("optedOut") ?: false,
            blocked = obj.bool("blocked") ?: false,
        )
    }

    /** `GET /api/texts/conversations`. */
    fun conversations(body: String?): ConversationPage? {
        val root = HubResponses.parse(body) ?: return null
        val rows = root.arrayOrNull("conversations") ?: return null
        return ConversationPage(rows.objects().mapNotNull(::conversation), cursor(root))
    }

    /** `GET /api/texts/conversations/:number`. */
    fun thread(body: String?): ConversationThread? {
        val root = HubResponses.parse(body) ?: return null
        val head = root.objectOrNull("conversation")?.let(::conversation) ?: return null
        val messages = root.arrayOrNull("messages") ?: return null
        return ConversationThread(head, messages.objects().mapNotNull(::text), cursor(root))
    }

    /** `GET /api/texts/:id`: `{text}`. */
    fun single(body: String?): TextMessage? = HubResponses.parse(body)?.objectOrNull("text")?.let(::text)

    /**
     * `POST /api/texts`: any answer the server gave. A 2xx with a text is [SendAnswer.Sent]; everything else is a
     * refusal with the server's code (`http_<status>` without one) and the text it carries, if any.
     */
    fun send(status: Int, body: String?): SendAnswer {
        val root = HubResponses.parse(body)
        val text = root?.objectOrNull("text")?.let(::text)
        if (status in 200..299 && text != null) return SendAnswer.Sent(text, replayed = root.bool("replayed") ?: (status == 200))
        val error = root?.objectOrNull("error")
        return SendAnswer.Refused(
            status = status,
            code = error?.string("code")?.takeIf { it.isNotBlank() } ?: "http_$status",
            message = error?.string("message")?.takeIf { it.isNotBlank() },
            text = text,
        )
    }

    /** `GET /api/people/:number/history`. Items of a type this version does not know are skipped. */
    fun history(body: String?): PersonHistory? {
        val root = HubResponses.parse(body) ?: return null
        val personObject = root.objectOrNull("person") ?: return null
        val number = personObject.string("number")?.takeIf(::isPartyNumber) ?: return null
        val contact = contact(personObject.objectOrNull("contact"))
        val person = Person(
            number = number,
            name = personObject.string("name")?.trim()?.takeIf { it.isNotEmpty() } ?: contact?.name,
            contact = contact,
            blocked = personObject.bool("blocked") ?: false,
            optedOut = personObject.bool("optedOut"),
        )
        val items = root.arrayOrNull("items") ?: return null
        return PersonHistory(
            person = person,
            texting = root.bool("texting") ?: false,
            items = items.objects().mapNotNull(::historyItem),
            nextCursor = cursor(root),
        )
    }

    fun historyItem(obj: JsonObject): HistoryItem? {
        return when (obj.string("type")) {
            "call" -> {
                val call = obj.objectOrNull("call") ?: return null
                val id = call.string("id")?.takeIf { CALL_ID.matches(it) } ?: return null
                val at = obj.string("at")?.takeIf { it.isNotBlank() } ?: return null
                val kind = when (call.string("kind")) {
                    "assistant" -> CallKind.ASSISTANT
                    "human" -> CallKind.HUMAN
                    "voicemail" -> CallKind.VOICEMAIL
                    "missed" -> CallKind.MISSED
                    "blocked" -> CallKind.BLOCKED
                    "outgoing" -> CallKind.OUTGOING
                    else -> CallKind.OTHER
                }
                HistoryItem.Call(
                    at,
                    HistoryCall(
                        id = id,
                        kind = kind,
                        outgoing = kind == CallKind.OUTGOING || call.string("direction") == "outgoing",
                        durationSecs = call.int("durationSecs")?.takeIf { it >= 0 },
                        summary = call.string("summary")?.trim()?.takeIf { it.isNotEmpty() },
                    ),
                )
            }
            "text" -> {
                val text = obj.objectOrNull("text")?.let(::text) ?: return null
                HistoryItem.Text(obj.string("at")?.takeIf { it.isNotBlank() } ?: text.at, text)
            }
            else -> null
        }
    }

    /** The other party of a text: E.164, or a short code's 3 to 8 digits. */
    fun isPartyNumber(value: String): Boolean = E164.matches(value) || SHORT_CODE.matches(value)

    private fun cursor(root: JsonObject): String? = root.string("nextCursor")?.takeIf { CURSOR.matches(it) }

    private fun JsonArray.objects(): List<JsonObject> = mapNotNull { it.takeIf(JsonElement::isJsonObject)?.asJsonObject }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.int(name: String): Int? {
        val value = get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asDouble ?: return null
        return if (value == Math.floor(value) && value in Int.MIN_VALUE.toDouble()..Int.MAX_VALUE.toDouble()) value.toInt() else null
    }

    private fun JsonObject.bool(name: String): Boolean? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean

    private fun JsonObject.arrayOrNull(name: String): JsonArray? = get(name)?.takeIf(JsonElement::isJsonArray)?.asJsonArray

    private fun JsonObject.objectOrNull(name: String): JsonObject? = get(name)?.takeIf(JsonElement::isJsonObject)?.asJsonObject

    private val TEXT_ID = Regex("^t_[0-9a-f]{32}$")
    private val CALL_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
    private val CURSOR = Regex("^[A-Za-z0-9_-]{1,300}$")
    private val E164 = Regex("^\\+[1-9]\\d{6,14}$")
    private val SHORT_CODE = Regex("^\\d{3,8}$")

    /** A text id as the server makes them. */
    fun isTextId(value: String): Boolean = TEXT_ID.matches(value)
}

/** What the texting screens and the person history ask of the owner API. */
interface TextingApi {
    /** `GET /api/people/:number/history`: everything with one person, newest first. */
    suspend fun history(session: AppSession, number: String, cursor: String?, limit: Int = PAGE_SIZE): HubResult<PersonHistory>

    /** `GET /api/texts/conversations`: one row per person, newest first. */
    suspend fun conversations(session: AppSession, cursor: String?, limit: Int = PAGE_SIZE): HubResult<ConversationPage>

    /** `GET /api/texts/conversations/:number`: one conversation, newest text first. */
    suspend fun conversation(session: AppSession, number: String, cursor: String?, limit: Int = PAGE_SIZE): HubResult<ConversationThread>

    /** `POST /api/texts/conversations/:number/read`. */
    suspend fun markRead(session: AppSession, number: String): HubResult<Unit>

    /** `GET /api/texts/:id`. */
    suspend fun text(session: AppSession, id: String): HubResult<TextMessage>

    /**
     * `POST /api/texts` with [key] as the `Idempotency-Key`. Any answer the server gave is [HubResult.Ok] (a refusal
     * included, as [SendAnswer.Refused]); [HubResult.Failed] means no answer, so it is not known whether it went out.
     */
    suspend fun send(session: AppSession, to: String, text: String, key: String): HubResult<SendAnswer>

    companion object {
        const val PAGE_SIZE = 30
    }
}

/** Errors of these routes that the screens act on. */
object TextingErrors {
    /** Texting is switched off on the server: hide every texting screen. */
    fun isTextingOff(error: HubError): Boolean = (error as? HubError.Refused)?.code == "texting_off"

    /** The server has no such route (a Worker older than the person history): treat the history as not available. */
    fun isMissingRoute(error: HubError): Boolean = (error as? HubError.Refused)?.code.let { it == "not_found" || it == "http_404" }
}

class HttpTextingApi(baseUrl: String, isOnline: () -> Boolean) : TextingApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun history(session: AppSession, number: String, cursor: String?, limit: Int): HubResult<PersonHistory> =
        http.request("GET", "/api/people/${encode(number)}/history${paging(cursor, limit)}", session, read = TextingParser::history)

    override suspend fun conversations(session: AppSession, cursor: String?, limit: Int): HubResult<ConversationPage> =
        http.request("GET", "/api/texts/conversations${paging(cursor, limit)}", session, read = TextingParser::conversations)

    override suspend fun conversation(session: AppSession, number: String, cursor: String?, limit: Int): HubResult<ConversationThread> =
        http.request("GET", "/api/texts/conversations/${encode(number)}${paging(cursor, limit)}", session, read = TextingParser::thread)

    override suspend fun markRead(session: AppSession, number: String): HubResult<Unit> =
        http.request("POST", "/api/texts/conversations/${encode(number)}/read", session) { Unit }

    override suspend fun text(session: AppSession, id: String): HubResult<TextMessage> =
        http.request("GET", "/api/texts/${encode(id)}", session, read = TextingParser::single)

    override suspend fun send(session: AppSession, to: String, text: String, key: String): HubResult<SendAnswer> {
        val body = HubResponses.json(mapOf("to" to to, "text" to text))
        return when (val answer = http.exchange("POST", "/api/texts", session, body, mapOf("Idempotency-Key" to key))) {
            is HubResult.Failed -> answer
            is HubResult.Ok -> {
                val (status, text) = answer.value
                // A signed-out session is the app's business, not the text's.
                if (status == 401) HubResult.Failed(HubResponses.error(status, text)) else HubResult.Ok(TextingParser.send(status, text))
            }
        }
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun paging(cursor: String?, limit: Int): String =
        "?limit=$limit" + (cursor?.let { "&cursor=" + encode(it) } ?: "")
}
