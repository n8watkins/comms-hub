package dev.n8builds.commshub.ui.hours

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** The place a window is being added or changed. [index] null: a new window. */
private data class WindowEdit(val day: Int, val index: Int?, val initial: RingWindow)

/**
 * The Hours part of Settings: the switch "The receptionist takes every call", what a call does right now, the
 * week as seven rows of ring windows, and Save. It only draws [state] and reports taps; the screen keeps no
 * value of its own that the server did not accept, apart from the unsaved edits in [HoursState.draft].
 */
@Composable
fun HoursSection(
    state: HoursState,
    onTakeAll: (Boolean) -> Unit,
    onEdit: (List<List<RingWindow>>) -> Unit,
    onSave: () -> Unit,
    onDiscard: () -> Unit,
    onRetry: () -> Unit,
) {
    var editing by rememberSaveable(stateSaver = EditSaver) { mutableStateOf<WindowEdit?>(null) }
    val server = state.server
    Column(modifier = Modifier.fillMaxWidth()) {
        if (server == null) {
            LoadRow(state, onRetry)
            return@Column
        }
        TakeAllRow(
            checked = server.takeAll,
            enabled = state.busy == HoursBusy.NONE,
            working = state.busy == HoursBusy.SWITCHING,
            onChange = onTakeAll,
        )
        StateSentence(server.message, ringsNow = server.ringsNow)
        if (state.failure?.of == HoursFailureOf.SWITCH) Problem(R.string.hours_switch_failed, state.failure.error)
        if (state.failure?.of == HoursFailureOf.LOAD) Problem(R.string.hours_load_failed, state.failure.error)
        HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(stringResource(R.string.hours_week_title), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(
                stringResource(if (server.takeAll) R.string.hours_take_all_on_note else R.string.hours_week_body),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (!server.saved) {
                Text(stringResource(R.string.hours_not_saved_yet), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        val days = state.days
        val locked = state.busy == HoursBusy.SAVING
        for (day in 0 until ScheduleEditing.DAYS) {
            DayRow(
                name = HoursText.dayName(day),
                windows = days[day],
                enabled = !locked,
                onAdd = { ScheduleEditing.suggestion(days[day])?.let { editing = WindowEdit(day, null, it) } },
                onEdit = { index -> editing = WindowEdit(day, index, days[day][index]) },
                onRemove = { index -> onEdit(ScheduleEditing.remove(days, day, index)) },
            )
        }
        TextButton(
            onClick = { onEdit(ScheduleEditing.copyMondayToWeekdays(days)) },
            enabled = !locked && !ScheduleEditing.weekdaysAlreadyMatchMonday(days),
            modifier = Modifier.padding(horizontal = 8.dp).heightIn(min = 48.dp),
        ) {
            Icon(Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp))
            Text(stringResource(R.string.hours_copy_monday), modifier = Modifier.padding(start = 8.dp))
        }
        if (state.failure?.of == HoursFailureOf.SAVE) Problem(R.string.hours_save_failed, state.failure.error)
        if (state.dirty) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.hours_unsaved), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Button(onClick = onSave, enabled = !locked, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(if (locked) R.string.hours_saving else R.string.hours_save))
                    }
                    TextButton(onClick = onDiscard, enabled = !locked, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.hours_discard))
                    }
                }
            }
        }
    }
    editing?.let { edit ->
        val windows = state.days[edit.day]
        WindowDialog(
            dayName = HoursText.dayName(edit.day),
            initial = edit.initial,
            problemFor = { ScheduleEditing.problem(windows, edit.index, it) },
            onConfirm = { window ->
                editing = null
                onEdit(if (edit.index == null) ScheduleEditing.add(state.days, edit.day, window) else ScheduleEditing.replace(state.days, edit.day, edit.index, window))
            },
            onRemove = edit.index?.let { index ->
                {
                    editing = null
                    onEdit(ScheduleEditing.remove(state.days, edit.day, index))
                }
            },
            onDismiss = { editing = null },
        )
    }
}

@Composable
private fun LoadRow(state: HoursState, onRetry: () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val failure = state.failure
        if (failure != null && failure.of == HoursFailureOf.LOAD) {
            Problem(R.string.hours_load_failed, failure.error, horizontalPadding = 0)
            TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.hours_retry)) }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(stringResource(R.string.hours_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun TakeAllRow(checked: Boolean, enabled: Boolean, working: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.SupportAgent, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(24.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(stringResource(R.string.hours_take_all_title), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(stringResource(R.string.hours_take_all_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (working) {
            CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
        } else {
            Switch(checked = checked, onCheckedChange = null, enabled = enabled)
        }
    }
}

/** What a call does right now, in the server's own words. */
@Composable
private fun StateSentence(message: String, ringsNow: Boolean) {
    if (message.isBlank()) return
    val color = if (ringsNow) LocalCallColors.current.connected else MaterialTheme.colorScheme.onSurface
    Text(
        text = message,
        style = MaterialTheme.typography.titleSmall,
        color = color,
        modifier = Modifier.fillMaxWidth().padding(start = 56.dp, end = 16.dp, bottom = 8.dp),
    )
}

@Composable
private fun Problem(format: Int, error: HubError, horizontalPadding: Int = 16) {
    val reason = HoursText.refusal(error) ?: stringResource(
        when (HoursText.problem(error)) {
            HoursProblem.OFFLINE -> R.string.hours_problem_offline
            HoursProblem.UNREACHABLE -> R.string.hours_problem_unreachable
            HoursProblem.OTHER -> R.string.hours_problem_other
        },
    )
    Text(
        text = stringResource(format, reason),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.fillMaxWidth().padding(horizontal = horizontalPadding.dp, vertical = 4.dp),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DayRow(
    name: String,
    windows: List<RingWindow>,
    enabled: Boolean,
    onAdd: () -> Unit,
    onEdit: (Int) -> Unit,
    onRemove: (Int) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp, top = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(name, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f))
            IconButton(
                onClick = onAdd,
                enabled = enabled && ScheduleEditing.suggestion(windows) != null,
                modifier = Modifier.size(48.dp),
            ) {
                Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.hours_add, name))
            }
        }
        if (windows.isEmpty()) {
            Text(
                stringResource(R.string.hours_day_empty),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 8.dp),
            )
        } else {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(bottom = 4.dp)) {
                windows.forEachIndexed { index, window ->
                    WindowChip(
                        text = HoursText.window(window),
                        enabled = enabled,
                        editDescription = stringResource(R.string.hours_edit, HoursText.window(window), name),
                        removeDescription = stringResource(R.string.hours_remove, HoursText.window(window), name),
                        onEdit = { onEdit(index) },
                        onRemove = { onRemove(index) },
                    )
                }
            }
        }
    }
}

/** One ring window: tap the time to change it, tap the cross to remove it. */
@Composable
private fun WindowChip(
    text: String,
    enabled: Boolean,
    editDescription: String,
    removeDescription: String,
    onEdit: () -> Unit,
    onRemove: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                contentAlignment = Alignment.CenterStart,
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .clickable(enabled = enabled, onClickLabel = editDescription, onClick = onEdit)
                    .padding(start = 16.dp, end = 4.dp),
            ) {
                Text(text = text, style = MaterialTheme.typography.labelLarge)
            }
            IconButton(onClick = onRemove, enabled = enabled, modifier = Modifier.size(48.dp)) {
                Icon(Icons.Outlined.Close, contentDescription = removeDescription, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WindowDialog(
    dayName: String,
    initial: RingWindow,
    problemFor: (RingWindow) -> WindowProblem?,
    onConfirm: (RingWindow) -> Unit,
    onRemove: (() -> Unit)?,
    onDismiss: () -> Unit,
) {
    var start by rememberSaveable { mutableIntStateOf(initial.start) }
    var end by rememberSaveable { mutableIntStateOf(initial.end) }
    var pickingEnd by rememberSaveable { mutableStateOf(false) }
    val problem = problemFor(RingWindow(start, end))
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(if (onRemove == null) R.string.hours_dialog_title_add else R.string.hours_dialog_title_edit, dayName)) },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = !pickingEnd,
                        onClick = { pickingEnd = false },
                        label = { Text(stringResource(R.string.hours_dialog_from, HoursText.time(start))) },
                    )
                    FilterChip(
                        selected = pickingEnd,
                        onClick = { pickingEnd = true },
                        label = { Text(stringResource(R.string.hours_dialog_until, HoursText.endTime(end))) },
                    )
                }
                key(pickingEnd) {
                    val minutes = if (pickingEnd) end else start
                    val picker = rememberTimePickerState(initialHour = (minutes / 60) % 24, initialMinute = minutes % 60, is24Hour = false)
                    LaunchedEffect(picker.hour, picker.minute) {
                        val picked = picker.hour * 60 + picker.minute
                        if (pickingEnd) end = if (picked == 0) RingWindow.DAY_MINUTES else picked else start = picked
                    }
                    TimePicker(state = picker)
                }
                problem?.let {
                    Text(
                        stringResource(
                            when (it) {
                                WindowProblem.ENDS_BEFORE_START -> R.string.hours_problem_ends_before_start
                                WindowProblem.OVERLAPS -> R.string.hours_problem_overlaps
                                WindowProblem.TOO_MANY -> R.string.hours_problem_too_many
                            },
                        ),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(RingWindow(start, end)) }, enabled = problem == null) { Text(stringResource(R.string.hours_dialog_ok)) }
        },
        dismissButton = {
            Row {
                if (onRemove != null) TextButton(onClick = onRemove) { Text(stringResource(R.string.hours_dialog_remove)) }
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
            }
        },
    )
}

/** Keeps the open dialog's place across a rotation. */
private val EditSaver = androidx.compose.runtime.saveable.listSaver<WindowEdit?, Int>(
    save = { edit -> if (edit == null) emptyList() else listOf(edit.day, edit.index ?: -1, edit.initial.start, edit.initial.end) },
    restore = { list -> if (list.size < 4) null else WindowEdit(list[0], list[1].takeIf { it >= 0 }, RingWindow(list[2], list[3])) },
)
