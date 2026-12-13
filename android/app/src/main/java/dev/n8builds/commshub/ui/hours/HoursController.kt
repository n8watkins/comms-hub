package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingHoursApi
import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** What the screen is waiting for. */
enum class HoursBusy { NONE, LOADING, SAVING, SWITCHING }

/** Which action the last failure belongs to, so the screen says it next to the right control. */
enum class HoursFailureOf { LOAD, SAVE, SWITCH }

data class HoursFailure(val of: HoursFailureOf, val error: HubError)

/**
 * The ringing hours as one value. [server] is only ever what the server last answered, so the screen never shows
 * a value the server did not accept as saved; [draft] holds the owner's edits to the week that are not saved yet.
 */
data class HoursState(
    val server: RingHours? = null,
    /** Unsaved edits to the week; null when the week on screen is the saved one. */
    val draft: List<List<RingWindow>>? = null,
    val busy: HoursBusy = HoursBusy.NONE,
    val failure: HoursFailure? = null,
) {
    /** The week on screen: the edits, or else the saved one. */
    val days: List<List<RingWindow>> get() = draft ?: server?.days ?: ScheduleEditing.empty()

    /** True when there is something to save, which is when the Save button shows. */
    val dirty: Boolean get() = server != null && draft != null && draft != server.days
}

object HoursReducer {
    /** A refresh keeps the owner's unsaved edits, unless the server now holds exactly what they typed. */
    fun loaded(state: HoursState, hours: RingHours): HoursState = state.copy(
        server = hours,
        draft = state.draft?.takeIf { it != hours.days },
        busy = HoursBusy.NONE,
        failure = if (state.failure?.of == HoursFailureOf.LOAD) null else state.failure,
    )

    fun edited(state: HoursState, days: List<List<RingWindow>>): HoursState {
        val server = state.server ?: return state
        return state.copy(draft = days.takeIf { it != server.days }, failure = null)
    }

    fun discarded(state: HoursState): HoursState = state.copy(draft = null, failure = null)

    fun started(state: HoursState, busy: HoursBusy): HoursState = state.copy(busy = busy, failure = null)

    /** A failed request changes nothing on screen except the sentence that says so. */
    fun failed(state: HoursState, of: HoursFailureOf, error: HubError): HoursState =
        state.copy(busy = HoursBusy.NONE, failure = HoursFailure(of, error))

    /** The server accepted a save: its answer is the week now, and the edits are done. */
    fun saved(state: HoursState, hours: RingHours): HoursState =
        state.copy(server = hours, draft = null, busy = HoursBusy.NONE, failure = null)

    /** The server accepted the switch; the owner's unsaved edits to the week stay. */
    fun switched(state: HoursState, hours: RingHours): HoursState =
        state.copy(server = hours, draft = state.draft?.takeIf { it != hours.days }, busy = HoursBusy.NONE, failure = null)
}

/**
 * Loads, edits and saves the ringing hours. It lives as long as the main screen and keeps nothing on disk: the
 * server is the only copy. Saving the week is explicit; the switch "The receptionist takes everything" is one tap
 * and is saved at once, with the week as the server holds it, never with unsaved edits.
 */
class HoursController(
    private val scope: CoroutineScope,
    private val api: RingHoursApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
) {
    private val _state = MutableStateFlow(HoursState())
    val state: StateFlow<HoursState> = _state.asStateFlow()

    /** Asks the server. One request at a time; a request while another runs changes nothing. */
    fun refresh() {
        val current = session() ?: return
        if (_state.value.busy != HoursBusy.NONE) return
        _state.value = HoursReducer.started(_state.value, HoursBusy.LOADING)
        scope.launch {
            when (val result = api.get(current)) {
                is HubResult.Ok -> _state.value = HoursReducer.loaded(_state.value, result.value)
                is HubResult.Failed -> fail(HoursFailureOf.LOAD, result.error)
            }
        }
    }

    fun edit(days: List<List<RingWindow>>) {
        _state.value = HoursReducer.edited(_state.value, days)
    }

    fun discard() {
        _state.value = HoursReducer.discarded(_state.value)
    }

    fun save() {
        val current = session() ?: return
        val now = _state.value
        val server = now.server ?: return
        val days = now.draft ?: return
        if (now.busy != HoursBusy.NONE) return
        _state.value = HoursReducer.started(now, HoursBusy.SAVING)
        scope.launch {
            when (val result = api.put(current, server.takeAll, days)) {
                is HubResult.Ok -> _state.value = HoursReducer.saved(_state.value, result.value)
                is HubResult.Failed -> fail(HoursFailureOf.SAVE, result.error)
            }
        }
    }

    fun setTakeAll(on: Boolean) {
        val current = session() ?: return
        val now = _state.value
        val server = now.server ?: return
        if (now.busy != HoursBusy.NONE || server.takeAll == on) return
        _state.value = HoursReducer.started(now, HoursBusy.SWITCHING)
        scope.launch {
            when (val result = api.put(current, on, server.days)) {
                is HubResult.Ok -> _state.value = HoursReducer.switched(_state.value, result.value)
                is HubResult.Failed -> fail(HoursFailureOf.SWITCH, result.error)
            }
        }
    }

    private fun fail(of: HoursFailureOf, error: HubError) {
        if (error == HubError.SessionRevoked) onSessionRevoked()
        _state.value = HoursReducer.failed(_state.value, of, error)
    }
}
