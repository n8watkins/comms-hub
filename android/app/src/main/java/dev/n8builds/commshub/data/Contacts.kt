package dev.n8builds.commshub.data

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import java.net.URLEncoder

/** One of the owner's Google contacts as the list shows it. Every text is untrusted: show it as plain text only. */
data class ContactItem(
    val id: String,
    val name: String,
    val organization: String?,
    /** In the owner's personal contact label, not a business contact. */
    val personal: Boolean,
    /** E.164 numbers, at least one. */
    val numbers: List<String>,
)

/** A call from one of a contact's numbers, as the contact screen lists it. */
data class ContactCall(val id: String, val startedAt: String, val kind: CallKind, val durationSecs: Int?)

data class ContactDetail(
    val item: ContactItem,
    /** The contact's numbers that are on the block list now. */
    val blockedNumbers: Set<String>,
    val recentCalls: List<ContactCall>,
)

data class ContactPage(val contacts: List<ContactItem>, val total: Int)

/** Reads the server's contacts JSON (worker/src/api/contacts.ts). Pure, so it is unit tested. */
object ContactsParser {

    fun page(body: String?): ContactPage? {
        val root = HubResponses.parse(body) ?: return null
        val array = root.arrayOrNull("contacts") ?: return null
        // A row the app cannot read is dropped, not fatal: one odd contact must not blank the list.
        val contacts = array.mapNotNull { element -> element.takeIf { it.isJsonObject }?.asJsonObject?.let(::item) }
        val total = root.get("total")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt ?: contacts.size
        return ContactPage(contacts, total.coerceAtLeast(contacts.size))
    }

    fun detail(body: String?): ContactDetail? {
        val contact = HubResponses.parse(body)?.objectOrNull("contact") ?: return null
        val item = item(contact) ?: return null
        return ContactDetail(
            item = item,
            blockedNumbers = contact.stringList("blockedNumbers").toSet(),
            recentCalls = contact.arrayOrNull("recentCalls")?.mapNotNull { element ->
                val obj = element.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                val id = obj.stringOrNull("id")?.takeIf { CALL_ID.matches(it) } ?: return@mapNotNull null
                val startedAt = obj.stringOrNull("startedAt")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                ContactCall(
                    id = id,
                    startedAt = startedAt,
                    kind = when (obj.stringOrNull("kind")) {
                        "assistant" -> CallKind.ASSISTANT
                        "human" -> CallKind.HUMAN
                        "voicemail" -> CallKind.VOICEMAIL
                        "missed" -> CallKind.MISSED
                        "blocked" -> CallKind.BLOCKED
                        else -> CallKind.OTHER
                    },
                    durationSecs = obj.get("durationSecs")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt,
                )
            }.orEmpty(),
        )
    }

    fun item(obj: JsonObject): ContactItem? {
        val id = obj.stringOrNull("id")?.takeIf { ID.matches(it) } ?: return null
        val numbers = obj.stringList("numbers").filter { E164.matches(it) }
        if (numbers.isEmpty()) return null
        val organization = obj.stringOrNull("organization")?.takeIf { it.isNotBlank() }
        val name = obj.stringOrNull("name")?.takeIf { it.isNotBlank() } ?: organization ?: numbers.first()
        return ContactItem(
            id = id,
            name = name,
            organization = organization,
            personal = obj.get("personal")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean ?: false,
            numbers = numbers,
        )
    }

    private fun JsonObject.stringOrNull(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.arrayOrNull(name: String): JsonArray? = get(name)?.takeIf(JsonElement::isJsonArray)?.asJsonArray

    private fun JsonObject.objectOrNull(name: String): JsonObject? = get(name)?.takeIf(JsonElement::isJsonObject)?.asJsonObject

    private fun JsonObject.stringList(name: String): List<String> =
        arrayOrNull(name)?.mapNotNull { e -> e.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString }.orEmpty()

    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val CALL_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
    private val E164 = Regex("^\\+[1-9][0-9]{6,14}$")
}

/** What the contact screens ask of the owner API. */
interface ContactsApi {
    /** `GET /api/contacts`: sorted by name; [query] narrows it on the server. */
    suspend fun list(session: AppSession, query: String): HubResult<ContactPage>

    /** `GET /api/contacts/:id`. */
    suspend fun detail(session: AppSession, id: String): HubResult<ContactDetail>
}

class HttpContactsApi(baseUrl: String, isOnline: () -> Boolean) : ContactsApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun list(session: AppSession, query: String): HubResult<ContactPage> {
        val search = query.trim().take(MAX_QUERY)
        val path = if (search.isEmpty()) "/api/contacts" else "/api/contacts?q=${URLEncoder.encode(search, "UTF-8")}"
        return http.request("GET", path, session, read = ContactsParser::page)
    }

    override suspend fun detail(session: AppSession, id: String): HubResult<ContactDetail> =
        http.request("GET", "/api/contacts/${URLEncoder.encode(id, "UTF-8")}", session, read = ContactsParser::detail)

    private companion object {
        const val MAX_QUERY = 60
    }
}
