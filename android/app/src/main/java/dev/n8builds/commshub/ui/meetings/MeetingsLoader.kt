package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingStatus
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
    /** Holds the owner has just confirmed or declined, until the server answers. */
    val deciding: Set<String> = emptySet(),
    /** Why the last decision did not go through, with the hold it was about; cleared when the next one starts. */
    val failure: DecisionFailure? = null,
) {
    /** The holds waiting for the owner's OK, in the server's order (soonest first). */
    val holds: List<Meeting> get() = items.filter { it.status == MeetingStatus.PENDING }

    /** The confirmed meetings still to come. */
    val upcoming: List<Meeting> get() = items.filter { it.status != MeetingStatus.PENDING }
}

enum class Decision { CONFIRM, DECLINE }

data class DecisionFailure(val id: String, val decision: Decision, val error: HubError)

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

    fun refreshed(state: MeetingsState, items: List<Meeting>): MeetingsState =
        state.copy(items = items, load = ListLoad.IDLE, loadedOnce = true, error = null)

    fun decisionStarted(state: MeetingsState, id: String): MeetingsState =
        state.copy(deciding = state.deciding + id, failure = null)

    /** A confirmed hold becomes a meeting in the same place; a declined one leaves the list. */
    fun decided(state: MeetingsState, id: String, decision: Decision, result: Meeting): MeetingsState {
        val items = when (decision) {
            Decision.CONFIRM -> state.items.map { if (it.id == id) result else it }
            Decision.DECLINE -> state.items.filter { it.id != id }
        }
        return state.copy(items = items, deciding = state.deciding - id)
    }

    fun decisionFailed(state: MeetingsState, id: String, decision: Decision, error: HubError): MeetingsState =
        state.copy(deciding = state.deciding - id, failure = DecisionFailure(id, decision, error))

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
                is HubResult.Ok -> _state.value = MeetingsReducer.refreshed(_state.value, result.value)
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    _state.value = MeetingsReducer.failed(_state.value, result.error)
                }
            }
        }
    }

    /**
     * Confirms or declines a hold, as the Hub does. Nothing changes on screen until the server accepted it; when it
     * did not, the hold stays and the card says why. A hold that was decided elsewhere meanwhile is picked up by a
     * quiet refresh.
     */
    fun decide(id: String, decision: Decision) {
        val current = session() ?: return
        if (id in _state.value.deciding) return
        _state.value = MeetingsReducer.decisionStarted(_state.value, id)
        scope.launch {
            val result = when (decision) {
                Decision.CONFIRM -> api.confirm(current, id)
                Decision.DECLINE -> api.decline(current, id)
            }
            when (result) {
                is HubResult.Ok -> _state.value = MeetingsReducer.decided(_state.value, id, decision, result.value)
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    _state.value = MeetingsReducer.decisionFailed(_state.value, id, decision, result.error)
                    // "Already decided" and "does not exist" mean the list is stale.
                    val stale = (result.error as? HubError.Refused)?.code.let { it == "already_decided" || it == "no_booking" }
                    if (stale) refresh()
                }
            }
        }
    }
}
