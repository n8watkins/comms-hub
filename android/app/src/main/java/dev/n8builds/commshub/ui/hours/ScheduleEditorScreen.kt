package dev.n8builds.commshub.ui.hours

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.ui.settings.SettingsDivider
import dev.n8builds.commshub.ui.settings.SettingsGroupHeading
import dev.n8builds.commshub.ui.settings.SettingsItem
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** Which time the picker dialog is changing. */
private enum class Picking { NONE, START, END }

/**
 * One schedule, opened from the Hours screen: its name, the days as seven circles, the start and end times, Delete,
 * and Cancel / Save pinned at the bottom. Nothing is saved until Save; Back is Cancel. An end at or before the start
 * runs past midnight into the next day, and the End row says "Next day".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScheduleEditorScreen(
    editor: ScheduleEditor,
    state: HoursState,
    onChange: (RingSchedule) -> Unit,
    onCancel: () -> Unit,
    onSave: () -> Unit,
    onDelete: () -> Unit,
) {
    BackHandler(onBack = onCancel)
    val draft = editor.draft
    val saving = state.busy == HoursBusy.SAVING
    val problem = ScheduleEditing.problem(state.server?.schedules.orEmpty(), draft)
    var picking by rememberSaveable { mutableStateOf(Picking.NONE) }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(if (editor.isNew) R.string.hours_editor_title_new else R.string.hours_editor_title)) },
                navigationIcon = {
                    IconButton(onClick = onCancel) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        bottomBar = {
            Row(modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp)) {
                TextButton(onClick = onCancel, enabled = !saving, modifier = Modifier.weight(1f).heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.cancel), style = MaterialTheme.typography.titleMedium)
                }
                TextButton(onClick = onSave, enabled = !saving && problem == null, modifier = Modifier.weight(1f).heightIn(min = 48.dp)) {
                    Text(stringResource(if (saving) R.string.hours_editor_saving else R.string.hours_editor_save), style = MaterialTheme.typography.titleMedium)
                }
            }
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(top = 4.dp, bottom = 16.dp),
        ) {
            EditorCard {
                TextField(
                    value = draft.name,
                    onValueChange = { onChange(ScheduleEditing.rename(draft, it)) },
                    label = { Text(stringResource(R.string.hours_editor_name)) },
                    singleLine = true,
                    enabled = !saving,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent,
                        disabledContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                        disabledIndicatorColor = Color.Transparent,
                    ),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
                )
            }
            SettingsGroupHeading(stringResource(R.string.hours_editor_days), inset = EditorTextInset)
            EditorCard {
                Text(
                    if (draft.days.isEmpty()) stringResource(R.string.hours_editor_no_days) else daysText(draft.days),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (draft.days.isEmpty()) LocalCallColors.current.connecting else MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp),
                )
                DayCircles(days = draft.days, enabled = !saving, onToggle = { onChange(ScheduleEditing.toggleDay(draft, it)) })
            }
            SettingsGroupHeading(stringResource(R.string.hours_editor_time), inset = EditorTextInset)
            EditorCard {
                SettingsItem(
                    title = stringResource(R.string.hours_editor_start),
                    value = HoursText.time(draft.start),
                    onClick = { picking = Picking.START },
                    enabled = !saving,
                    chevron = true,
                )
                SettingsDivider()
                SettingsItem(
                    title = stringResource(R.string.hours_editor_end),
                    value = if (draft.crossesMidnight) {
                        stringResource(R.string.hours_editor_end_next_day, HoursText.time(draft.end))
                    } else {
                        HoursText.time(draft.end)
                    },
                    onClick = { picking = Picking.END },
                    enabled = !saving,
                    chevron = true,
                )
            }
            Text(
                stringResource(R.string.hours_editor_midnight_note),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(start = 32.dp, end = 24.dp, top = 8.dp),
            )
            problem?.takeIf { it != ScheduleProblem.NO_DAYS }?.let {
                Text(
                    stringResource(
                        when (it) {
                            ScheduleProblem.NO_NAME -> R.string.hours_problem_no_name
                            ScheduleProblem.NO_DAYS -> R.string.hours_problem_no_days
                            ScheduleProblem.SAME_TIMES -> R.string.hours_problem_same_times
                            ScheduleProblem.TOO_MANY -> R.string.hours_problem_too_many
                        },
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.fillMaxWidth().padding(start = 32.dp, end = 24.dp, top = 8.dp),
                )
            }
            if (state.failure?.of == HoursFailureOf.SAVE) Problem(R.string.hours_save_failed, state.failure.error, horizontalPadding = 32)
            if (!editor.isNew) {
                OutlinedButton(
                    onClick = onDelete,
                    enabled = !saving,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.align(Alignment.CenterHorizontally).padding(top = 20.dp).heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.hours_editor_delete), color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
    if (picking != Picking.NONE) {
        TimeDialog(
            title = stringResource(if (picking == Picking.START) R.string.hours_editor_pick_start else R.string.hours_editor_pick_end),
            minute = if (picking == Picking.START) draft.start else draft.end,
            onPick = { minute ->
                onChange(if (picking == Picking.START) ScheduleEditing.withStart(draft, minute) else ScheduleEditing.withEnd(draft, minute))
                picking = Picking.NONE
            },
            onDismiss = { picking = Picking.NONE },
        )
    }
}

/** Where text inside the editor's cards starts: the card's 12 dp margin plus the rows' 20 dp inset. */
private val EditorTextInset = 32.dp

/** The editor's cards sit 12 dp from the edges, so the seven day circles get a full 48 dp each on a 360 dp phone. */
@Composable
private fun EditorCard(content: @Composable () -> Unit) {
    Surface(
        shape = ListCardShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
    ) {
        Column { content() }
    }
}

/** S M T W T F S, Sunday first as a US calendar reads (the server counts Monday as 0 and Sunday as 6). */
private val CircleOrder = listOf(6, 0, 1, 2, 3, 4, 5)

@Composable
private fun DayCircles(days: List<Int>, enabled: Boolean, onToggle: (Int) -> Unit) {
    val on = stringResource(R.string.hours_editor_day_on)
    val off = stringResource(R.string.hours_editor_day_off)
    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        for (day in CircleOrder) {
            val picked = day in days
            val label = stringResource(R.string.hours_editor_day, HoursText.dayName(day), if (picked) on else off)
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .toggleable(value = picked, enabled = enabled, role = Role.Checkbox, onValueChange = { onToggle(day) })
                    .semantics { contentDescription = label },
            ) {
                val scheme = MaterialTheme.colorScheme
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(36.dp)
                        .background(if (picked) scheme.primary else Color.Transparent, CircleShape)
                        .border(1.dp, if (picked) scheme.primary else scheme.outline, CircleShape),
                ) {
                    Text(
                        HoursText.dayLetter(day),
                        style = MaterialTheme.typography.titleSmall,
                        color = if (picked) scheme.onPrimary else scheme.onSurface,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeDialog(title: String, minute: Int, onPick: (Int) -> Unit, onDismiss: () -> Unit) {
    val picker = rememberTimePickerState(initialHour = (minute / 60) % 24, initialMinute = minute % 60, is24Hour = false)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                TimePicker(state = picker)
            }
        },
        confirmButton = { TextButton(onClick = { onPick(picker.hour * 60 + picker.minute) }) { Text(stringResource(R.string.hours_editor_ok)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}
