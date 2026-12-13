package dev.n8builds.commshub.ui.hours

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.settings.SettingsCard
import dev.n8builds.commshub.ui.settings.SettingsDivider
import dev.n8builds.commshub.ui.settings.SettingsGroupHeading
import dev.n8builds.commshub.ui.settings.SettingsIntro
import dev.n8builds.commshub.ui.settings.SettingsSwitchItem
import dev.n8builds.commshub.ui.settings.SwitchOrSpinner
import dev.n8builds.commshub.ui.theme.LocalCallColors

/**
 * The Hours screen of Settings: what a call does right now, the switch "Receptionist takes every call", and the
 * named schedules of when calls ring the owner, each one row with its own switch. Tapping a schedule opens it in the
 * editor ([ScheduleEditorScreen]). It only draws [state] and reports taps.
 */
@Composable
fun HoursSection(
    state: HoursState,
    onTakeAll: (Boolean) -> Unit,
    onToggle: (String, Boolean) -> Unit,
    onOpen: (String) -> Unit,
    onAdd: () -> Unit,
    onRetry: () -> Unit,
) {
    val server = state.server
    if (server == null) {
        SettingsCard { LoadRow(state, onRetry) }
        return
    }
    val idle = state.busy == HoursBusy.NONE
    if (server.message.isNotBlank()) {
        SettingsIntro(server.message, color = if (server.ringsNow) LocalCallColors.current.connected else MaterialTheme.colorScheme.onSurface)
    }
    SettingsCard {
        SettingsSwitchItem(
            title = stringResource(R.string.hours_take_all_title),
            value = stringResource(if (server.takeAll) R.string.hours_take_all_on else R.string.hours_take_all_off),
            checked = server.takeAll,
            onCheckedChange = onTakeAll,
            enabled = idle,
            working = state.switching == HoursState.TAKE_ALL,
        )
    }
    if (state.failure?.of == HoursFailureOf.SWITCH) Problem(R.string.hours_switch_failed, state.failure.error)
    if (state.failure?.of == HoursFailureOf.LOAD) Problem(R.string.hours_load_failed, state.failure.error)
    SettingsGroupHeading(stringResource(R.string.hours_week_title))
    SettingsCard {
        if (server.schedules.isEmpty()) {
            Text(
                stringResource(R.string.hours_none),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
            )
            SettingsDivider()
        }
        server.schedules.forEach { schedule ->
            ScheduleRow(
                schedule = schedule,
                paused = server.takeAll,
                enabled = idle,
                working = state.switching == schedule.id,
                onOpen = { onOpen(schedule.id) },
                onToggle = { onToggle(schedule.id, it) },
            )
            SettingsDivider()
        }
        AddRow(enabled = idle && server.schedules.size < RingSchedule.MAX_SCHEDULES, onAdd = onAdd)
    }
    val note = buildList {
        if (server.takeAll) add(stringResource(R.string.hours_week_paused))
        add(stringResource(R.string.hours_week_note))
        if (!server.saved) add(stringResource(R.string.hours_not_saved_yet))
    }.joinToString(" ")
    Text(
        note,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(start = 36.dp, end = 24.dp, top = 8.dp),
    )
}

/** "Weekdays, 9 AM to 5 PM", "Fri, Sun, 10 PM to 2 AM next day". */
@Composable
fun scheduleLine(schedule: RingSchedule): String = stringResource(R.string.hours_schedule_line, daysText(schedule.days), rangeText(schedule))

@Composable
fun daysText(days: List<Int>): String = when (val shape = HoursText.days(days)) {
    DaysShape.EveryDay -> stringResource(R.string.hours_every_day)
    DaysShape.Weekdays -> stringResource(R.string.hours_weekdays)
    DaysShape.Weekends -> stringResource(R.string.hours_weekends)
    is DaysShape.Some -> shape.names
}

@Composable
fun rangeText(schedule: RingSchedule): String = stringResource(
    if (schedule.crossesMidnight) R.string.hours_range_next_day else R.string.hours_range,
    HoursText.time(schedule.start),
    HoursText.time(schedule.end),
)

/** One schedule: the name and its days and times (tap to edit), a thin line, and its own switch (saved at once). */
@Composable
private fun ScheduleRow(
    schedule: RingSchedule,
    paused: Boolean,
    enabled: Boolean,
    working: Boolean,
    onOpen: () -> Unit,
    onToggle: (Boolean) -> Unit,
) {
    val active = schedule.enabled && !paused
    Row(modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(
            modifier = Modifier
                .weight(1f)
                .clickable(enabled = enabled, role = Role.Button, onClick = onOpen)
                .heightIn(min = 64.dp)
                .padding(start = 20.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
        ) {
            Text(schedule.name, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            Text(
                scheduleLine(schedule),
                style = MaterialTheme.typography.bodyMedium,
                color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Box(Modifier.width(1.dp).height(32.dp).background(MaterialTheme.colorScheme.outlineVariant))
        val label = stringResource(R.string.hours_schedule_switch, schedule.name)
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .toggleable(value = schedule.enabled, enabled = enabled, role = Role.Switch, onValueChange = onToggle)
                .semantics { contentDescription = label }
                .heightIn(min = 64.dp)
                .padding(start = 12.dp, end = 20.dp),
        ) {
            SwitchOrSpinner(checked = schedule.enabled, enabled = enabled, working = working)
        }
    }
}

@Composable
private fun AddRow(enabled: Boolean, onAdd: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, role = Role.Button, onClick = onAdd)
            .heightIn(min = 52.dp)
            .padding(horizontal = 20.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        val color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
        Icon(Icons.Outlined.Add, contentDescription = null, tint = color, modifier = Modifier.size(22.dp))
        Text(stringResource(R.string.hours_add_schedule), style = MaterialTheme.typography.bodyLarge, color = color)
    }
}

@Composable
private fun LoadRow(state: HoursState, onRetry: () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
internal fun Problem(format: Int, error: HubError, horizontalPadding: Int = 36) {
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
        modifier = Modifier.fillMaxWidth().padding(horizontal = horizontalPadding.dp, vertical = 6.dp),
    )
}
