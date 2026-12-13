package dev.n8builds.commshub.data

import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult

/** A new Google contact the owner typed in the "Save as contact" sheet. */
data class NewContact(val name: String, val number: String, val company: String?)

/** What the server saved, or the contact the number already belonged to. */
data class SavedContact(val name: String, val organization: String?, /** False when the number was a contact already. */ val created: Boolean)

object SaveContactRequests {
    /** The JSON body for `POST /api/contacts`; the company is left out when empty. */
    fun body(contact: NewContact): String = JsonObject().apply {
        addProperty("name", contact.name)
        addProperty("number", contact.number)
        contact.company?.let { addProperty("company", it) }
    }.toString()

    /** The 200 or 201 answer. Null when it has no contact name, so a state the server did not confirm is never shown. */
    fun saved(body: String?): SavedContact? {
        val root = HubResponses.parse(body) ?: return null
        val contact = root.get("contact")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
        val name = contact.get("name")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotBlank() } ?: return null
        val organization = contact.get("organization")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString?.takeIf { it.isNotBlank() }
        val created = root.get("created")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean ?: true
        return SavedContact(name, organization, created)
    }
}

/** `POST /api/contacts`. */
interface SaveContactApi {
    suspend fun save(session: AppSession, contact: NewContact): HubResult<SavedContact>
}

class HttpSaveContactApi(baseUrl: String, isOnline: () -> Boolean) : SaveContactApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun save(session: AppSession, contact: NewContact): HubResult<SavedContact> =
        http.request("POST", "/api/contacts", session, jsonBody = SaveContactRequests.body(contact), read = SaveContactRequests::saved)
}
