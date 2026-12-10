package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingsApi
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.history.ListLoad
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The meetings list as one value. Nothing of it is kept on the phone. */
data class MeetingsState(
    val items: List<Meeting> = emptyList(),
    val load: ListLoad = ListLoad.IDLE,
    /** The last failure, kept until the next try starts. */
    val error: HubError? = null,
    /** True once a request has finished, so "nothing yet" is not confused with "not asked yet". */
    val loadedOnce: Boolean = false,
)

/** What the meetings screen shows. */
sealed interface MeetingsMode {
    data object Loading : MeetingsMode
    data object Empty : MeetingsMode
    data class Failed(val error: HubError) : MeetingsMode
    data object Content : MeetingsMode
}

object MeetingsReducer {
    fun mode(state: MeetingsState): MeetingsMode = when {
        state.items.isNotEmpty() -> MeetingsMode.Content
        state.error != null -> MeetingsMode.Failed(state.error)
        state.loadedOnce -> MeetingsMode.Empty
        else -> MeetingsMode.Loading
    }

    fun refreshStarted(state: MeetingsState): MeetingsState =
        if (state.load != ListLoad.IDLE) {
            state
        } else {
            state.copy(load = if (state.items.isEmpty()) ListLoad.INITIAL else ListLoad.REFRESHING, error = null)
        }

    fun refreshed(items: List<Meeting>): MeetingsState =
        MeetingsState(items = items, load = ListLoad.IDLE, loadedOnce = true)

    /** A failed refresh keeps the meetings already shown and says why in a banner. */
    fun failed(state: MeetingsState, error: HubError): MeetingsState =
        state.copy(load = ListLoad.IDLE, error = error, loadedOnce = true)
}

/**
 * Loads the upcoming meetings for the open Meetings view. It lives as long as the Calls tab and holds
 * nothing on disk: the server stays the only copy.
 */
class MeetingsLoader(
    private val scope: CoroutineScope,
    private val api: MeetingsApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
) {
    private val _state = MutableStateFlow(MeetingsState())
    val state: StateFlow<MeetingsState> = _state.asStateFlow()
    private var job: Job? = null

    /** Asks the server, quietly: only a pull to refresh shows a spinner (the screen decides that). */
    fun refresh() {
        val current = session() ?: return
        // One request at a time: a second pull while one runs changes nothing.
        if (_state.value.load != ListLoad.IDLE) return
        _state.value = MeetingsReducer.refreshStarted(_state.value)
        job?.cancel()
        job = scope.launch {
            when (val result = api.upcoming(current)) {
                is HubResult.Ok -> _state.value = MeetingsReducer.refreshed(result.value)
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    _state.value = MeetingsReducer.failed(_state.value, result.error)
                }
            }
        }
    }
}
