package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.NewContact
import dev.n8builds.commshub.data.SaveContactApi
import dev.n8builds.commshub.data.SavedContact
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

const val MAX_CONTACT_TEXT = 100

/** What is typed in the sheet, what is going on, and what the server last said. */
data class SaveContactState(
    val name: String,
    val company: String = "",
    val busy: Boolean = false,
    /** The last failure, kept until the next try starts. */
    val error: HubError? = null,
    /** Set only after the server accepted the contact. */
    val saved: SavedContact? = null,
)

/** Why the typed text cannot be sent yet. */
enum class FormProblem { NAME_REQUIRED, NAME_TOO_LONG, COMPANY_TOO_LONG }

object SaveContactForm {
    fun problem(name: String, company: String): FormProblem? = when {
        name.trim().isEmpty() -> FormProblem.NAME_REQUIRED
        name.trim().length > MAX_CONTACT_TEXT -> FormProblem.NAME_TOO_LONG
        company.trim().length > MAX_CONTACT_TEXT -> FormProblem.COMPANY_TOO_LONG
        else -> null
    }

    /** The request for the typed text, or null while [problem] has something to say. Spaces are trimmed and an empty company is left out. */
    fun contact(name: String, company: String, number: String): NewContact? =
        if (problem(name, company) != null) null else NewContact(name.trim().replace(Regex("\\s+"), " "), number, company.trim().takeIf { it.isNotEmpty() })
}

/**
 * Saves one caller as a Google contact through the server. Nothing is shown as saved until the server answered:
 * [SaveContactState.saved] stays null on every failure, and the sheet stays open with the sentence.
 */
class SaveContactController(
    private val scope: CoroutineScope,
    private val api: SaveContactApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val number: String,
    initialName: String,
    initialCompany: String = "",
) {
    private val _state = MutableStateFlow(SaveContactState(name = initialName, company = initialCompany))
    val state: StateFlow<SaveContactState> = _state.asStateFlow()

    fun setName(value: String) {
        _state.value = _state.value.copy(name = value.take(MAX_CONTACT_TEXT + 1))
    }

    fun setCompany(value: String) {
        _state.value = _state.value.copy(company = value.take(MAX_CONTACT_TEXT + 1))
    }

    fun save() {
        val before = _state.value
        if (before.busy || before.saved != null) return
        val contact = SaveContactForm.contact(before.name, before.company, number) ?: return
        val current = session() ?: return
        _state.value = before.copy(busy = true, error = null)
        scope.launch {
            when (val result = api.save(current, contact)) {
                is HubResult.Ok -> _state.value = _state.value.copy(busy = false, saved = result.value)
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    _state.value = _state.value.copy(busy = false, error = result.error)
                }
            }
        }
    }
}

/** Which sentence explains a failed save. */
enum class SaveProblem { NEEDS_WRITE, NOT_CONNECTED, GOOGLE_REFUSED, OFFLINE, UNREACHABLE, OTHER }

object SaveContactText {
    fun problem(error: HubError): SaveProblem = when (error) {
        HubError.NoNetwork -> SaveProblem.OFFLINE
        HubError.Unreachable, HubError.RateLimited -> SaveProblem.UNREACHABLE
        is HubError.Refused -> when (error.code) {
            "needs_contacts_write" -> SaveProblem.NEEDS_WRITE
            "google_not_connected" -> SaveProblem.NOT_CONNECTED
            "google_refused" -> SaveProblem.GOOGLE_REFUSED
            else -> SaveProblem.OTHER
        }
        else -> SaveProblem.OTHER
    }
}
