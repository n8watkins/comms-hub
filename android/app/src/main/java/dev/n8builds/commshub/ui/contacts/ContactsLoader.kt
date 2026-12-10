package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.data.ContactsApi
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The contact list as one value. Contacts are never kept on the phone, so there is no saved copy. */
data class ContactListState(
    val query: String = "",
    val contacts: List<ContactItem> = emptyList(),
    /** How many contacts match on the server; more than [contacts] when the server cut the list. */
    val total: Int = 0,
    val loading: Boolean = false,
    val error: HubError? = null,
    /** True once a request has finished, so "no contacts" is not confused with "not asked yet". */
    val loadedOnce: Boolean = false,
)

/** What the contact list screen shows. */
sealed interface ContactListMode {
    data object Loading : ContactListMode
    data object Empty : ContactListMode
    data object NoMatch : ContactListMode
    data class Failed(val error: HubError) : ContactListMode
    data object Content : ContactListMode
}

object ContactListReducer {
    fun mode(state: ContactListState): ContactListMode = when {
        state.contacts.isNotEmpty() -> ContactListMode.Content
        state.error != null -> ContactListMode.Failed(state.error)
        !state.loadedOnce -> ContactListMode.Loading
        state.query.isBlank() -> ContactListMode.Empty
        else -> ContactListMode.NoMatch
    }
}

/**
 * Loads the contact list for one open screen. A new search cancels the one before it, so a slow
 * answer to an old query never replaces the list for the new one.
 */
class ContactsLoader(
    private val scope: CoroutineScope,
    private val api: ContactsApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
) {
    private val _state = MutableStateFlow(ContactListState())
    val state: StateFlow<ContactListState> = _state.asStateFlow()
    private var job: Job? = null

    /** Loads the list for [query] (the whole list when blank). */
    fun search(query: String) {
        val current = session() ?: return
        job?.cancel()
        _state.value = _state.value.copy(query = query, loading = true, error = null)
        job = scope.launch {
            when (val result = api.list(current, query)) {
                is HubResult.Ok -> _state.value = _state.value.copy(
                    contacts = result.value.contacts,
                    total = result.value.total,
                    loading = false,
                    loadedOnce = true,
                )
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    // The list on screen may be for another search, so a failure shows the failure, not a stale list.
                    _state.value = _state.value.copy(contacts = emptyList(), total = 0, loading = false, error = result.error, loadedOnce = true)
                }
            }
        }
    }

    fun refresh() = search(_state.value.query)
}
