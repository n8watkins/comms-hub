package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingHoursApi
import dev.n8builds.commshub.data.RingSchedule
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

/** The schedule open in the editor. [isNew] is true until it has been saved once, and hides Delete. */
data class ScheduleEditor(val draft: RingSchedule, val isNew: Boolean)

/**
 * The ringing hours as one value. [server] is only ever what the server last answered, so the list never shows a
 * value the server did not accept as saved; [editor] holds the one schedule being edited, not saved yet.
 */
data class HoursState(
    val server: RingHours? = null,
    val editor: ScheduleEditor? = null,
    val busy: HoursBusy = HoursBusy.NONE,
    /** What a SWITCHING request is for: [TAKE_ALL] or a schedule's id, so only that switch shows it is working. */
    val switching: String? = null,
    val failure: HoursFailure? = null,
) {
    companion object {
        const val TAKE_ALL = "takeAll"
    }
}

object HoursReducer {
    /** A refresh keeps an open editor and its edits. */
    fun loaded(state: HoursState, hours: RingHours): HoursState = state.copy(
        server = hours,
        busy = HoursBusy.NONE,
        failure = if (state.failure?.of == HoursFailureOf.LOAD) null else state.failure,
    )

    fun opened(state: HoursState, editor: ScheduleEditor): HoursState = state.copy(editor = editor, failure = null)

    fun edited(state: HoursState, draft: RingSchedule): HoursState =
        state.editor?.let { state.copy(editor = it.copy(draft = draft)) } ?: state

    fun closed(state: HoursState): HoursState = state.copy(editor = null, failure = if (state.failure?.of == HoursFailureOf.SAVE) null else state.failure)

    fun started(state: HoursState, busy: HoursBusy, switching: String? = null): HoursState =
        state.copy(busy = busy, switching = switching, failure = null)

    /** A failed request changes nothing on screen except the sentence that says so; the editor stays open. */
    fun failed(state: HoursState, of: HoursFailureOf, error: HubError): HoursState =
        state.copy(busy = HoursBusy.NONE, switching = null, failure = HoursFailure(of, error))

    /** The server accepted a save or a delete: its answer is the list now, and the editor closes. */
    fun saved(state: HoursState, hours: RingHours): HoursState =
        state.copy(server = hours, editor = null, busy = HoursBusy.NONE, switching = null, failure = null)

    /** The server accepted a switch; an open editor stays as it is. */
    fun switched(state: HoursState, hours: RingHours): HoursState =
        state.copy(server = hours, busy = HoursBusy.NONE, switching = null, failure = null)
}

/**
 * Loads and changes the ringing hours. It lives as long as the main screen and keeps nothing on disk: the server is
 * the only copy. The switch "Receptionist takes every call" and each schedule's own switch are one tap and are
 * saved at once; a schedule opened in the editor is saved only by Save (or removed by Delete).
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

    fun setTakeAll(on: Boolean) {
        val server = _state.value.server ?: return
        if (server.takeAll == on) return
        put(HoursBusy.SWITCHING, HoursState.TAKE_ALL, on, server.schedules, HoursFailureOf.SWITCH, HoursReducer::switched)
    }

    /** A schedule's own switch. */
    fun setEnabled(id: String, on: Boolean) {
        val server = _state.value.server ?: return
        if (server.schedules.none { it.id == id && it.enabled != on }) return
        put(HoursBusy.SWITCHING, id, server.takeAll, ScheduleEditing.setEnabled(server.schedules, id, on), HoursFailureOf.SWITCH, HoursReducer::switched)
    }

    fun openNew() {
        val server = _state.value.server ?: return
        _state.value = HoursReducer.opened(_state.value, ScheduleEditor(ScheduleEditing.newSchedule(server.schedules), isNew = true))
    }

    fun open(id: String) {
        val schedule = _state.value.server?.schedules?.firstOrNull { it.id == id } ?: return
        _state.value = HoursReducer.opened(_state.value, ScheduleEditor(schedule, isNew = false))
    }

    fun edit(draft: RingSchedule) {
        _state.value = HoursReducer.edited(_state.value, draft)
    }

    fun close() {
        if (_state.value.busy == HoursBusy.SAVING) return
        _state.value = HoursReducer.closed(_state.value)
    }

    /** Saves the schedule in the editor, with every other schedule as the server holds it. */
    fun save() {
        val now = _state.value
        val server = now.server ?: return
        val draft = now.editor?.draft ?: return
        if (ScheduleEditing.problem(server.schedules, draft) != null) return
        put(HoursBusy.SAVING, null, server.takeAll, ScheduleEditing.upsert(server.schedules, draft), HoursFailureOf.SAVE, HoursReducer::saved)
    }

    fun delete() {
        val now = _state.value
        val server = now.server ?: return
        val editor = now.editor?.takeIf { !it.isNew } ?: return
        put(HoursBusy.SAVING, null, server.takeAll, ScheduleEditing.remove(server.schedules, editor.draft.id), HoursFailureOf.SAVE, HoursReducer::saved)
    }

    private fun put(
        busy: HoursBusy,
        switching: String?,
        takeAll: Boolean,
        schedules: List<RingSchedule>,
        of: HoursFailureOf,
        done: (HoursState, RingHours) -> HoursState,
    ) {
        val current = session() ?: return
        if (_state.value.busy != HoursBusy.NONE) return
        _state.value = HoursReducer.started(_state.value, busy, switching)
        scope.launch {
            when (val result = api.put(current, takeAll, schedules)) {
                is HubResult.Ok -> _state.value = done(_state.value, result.value)
                is HubResult.Failed -> fail(of, result.error)
            }
        }
    }

    private fun fail(of: HoursFailureOf, error: HubError) {
        if (error == HubError.SessionRevoked) onSessionRevoked()
        _state.value = HoursReducer.failed(_state.value, of, error)
    }
}
