package dev.n8builds.commshub.ui.meetings

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.dialer.LocalStartCallOnLine
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

/** What the owner is doing to a confirmed meeting at the moment: picking a day, a time, or reading the summary. */
sealed interface MoveStep {
    data class Day(val meeting: Meeting) : MoveStep
    data class Clock(val meeting: Meeting, val date: LocalDate) : MoveStep
    data class Summary(val meeting: Meeting, val newStart: Instant) : MoveStep
}

/**
 * The whole move flow: day, then time (both start on the meeting's current values), then a summary of the old and
 * the new time with the one button that sends it. Back from a step goes one step back; nothing is sent before the
 * summary's button.
 */
@Composable
fun MoveFlow(
    step: MoveStep,
    now: Instant,
    zone: ZoneId,
    locale: Locale,
    onStep: (MoveStep?) -> Unit,
    onMove: (Meeting, Instant) -> Unit,
) {
    when (step) {
        is MoveStep.Day -> DayDialog(step.meeting, now, zone, onClose = { onStep(null) }, onPicked = { onStep(MoveStep.Clock(step.meeting, it)) })
        is MoveStep.Clock -> ClockDialog(
            meeting = step.meeting,
            date = step.date,
            zone = zone,
            onBack = { onStep(MoveStep.Day(step.meeting)) },
            onPicked = { h, m -> onStep(MoveStep.Summary(step.meeting, RescheduleRules.combine(step.date, h, m, zone))) },
        )
        is MoveStep.Summary -> MoveSummaryDialog(
            meeting = step.meeting,
            newStart = step.newStart,
            now = now,
            zone = zone,
            locale = locale,
            onBack = {
                val d = step.newStart.atZone(zone).toLocalDate()
                onStep(MoveStep.Clock(step.meeting, d))
            },
            onMove = { onMove(step.meeting, step.newStart) },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DayDialog(meeting: Meeting, now: Instant, zone: ZoneId, onClose: () -> Unit, onPicked: (LocalDate) -> Unit) {
    val start = RescheduleRules.initial(meeting, zone)?.toLocalDate() ?: now.atZone(zone).toLocalDate()
    val state = rememberDatePickerState(
        initialSelectedDateMillis = RescheduleRules.pickerMillis(start),
        selectableDates = object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long): Boolean = RescheduleRules.selectable(utcTimeMillis, now, zone)
        },
    )
    DatePickerDialog(
        onDismissRequest = onClose,
        confirmButton = {
            TextButton(
                onClick = { state.selectedDateMillis?.let { onPicked(RescheduleRules.dateOfPicker(it)) } },
                enabled = state.selectedDateMillis != null,
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Text(stringResource(R.string.meetings_pick_next)) }
        },
        dismissButton = {
            TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_pick_cancel)) }
        },
    ) {
        DatePicker(state = state, title = { Text(stringResource(R.string.meetings_pick_day), modifier = Modifier.padding(start = 24.dp, top = 16.dp)) })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ClockDialog(meeting: Meeting, date: LocalDate, zone: ZoneId, onBack: () -> Unit, onPicked: (Int, Int) -> Unit) {
    val initial = RescheduleRules.initial(meeting, zone)
    val state = rememberTimePickerState(
        initialHour = initial?.hour ?: 9,
        initialMinute = initial?.minute ?: 0,
        is24Hour = DateFormat.is24HourFormat(LocalContext.current),
    )
    // The time picker is wider than an alert dialog allows, so it sits in a dialog of its own.
    Dialog(onDismissRequest = onBack, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(shape = MaterialTheme.shapes.extraLarge, tonalElevation = 6.dp, color = MaterialTheme.colorScheme.surfaceContainerHigh) {
            Column(
                modifier = Modifier.padding(24.dp).verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Text(
                    stringResource(R.string.meetings_pick_time),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth(),
                )
                TimePicker(state = state)
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onBack, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_pick_back)) }
                    TextButton(onClick = { onPicked(state.hour, state.minute) }, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.meetings_pick_next))
                    }
                }
            }
        }
    }
}

/** Old and new time side by side in words, the problem with the new one if any, and the button that sends it. */
@Composable
fun MoveSummaryDialog(
    meeting: Meeting,
    newStart: Instant,
    now: Instant,
    zone: ZoneId,
    locale: Locale,
    onBack: () -> Unit,
    onMove: () -> Unit,
) {
    val who = meeting.guestName.ifEmpty { stringResource(R.string.meeting_unknown_guest) }
    val old = MeetingText.parse(meeting.startsAt)
    val check = RescheduleRules.check(meeting, newStart, now)
    val length = MeetingText.length(meeting)
    AlertDialog(
        onDismissRequest = onBack,
        title = { Text(stringResource(R.string.meetings_move_title, who)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (old != null) Labelled(stringResource(R.string.meetings_move_now), RescheduleRules.dayAndTime(old, now, zone, locale))
                Labelled(stringResource(R.string.meetings_move_new), RescheduleRules.dayAndTime(newStart, now, zone, locale), strong = true)
                if (length != null) {
                    Text(stringResource(R.string.meetings_move_length, length), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                when (check) {
                    RescheduleCheck.OK -> Text(stringResource(R.string.meetings_move_body, who), style = MaterialTheme.typography.bodyMedium)
                    RescheduleCheck.SAME_AS_NOW -> Text(stringResource(R.string.meetings_move_same), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                    RescheduleCheck.IN_THE_PAST -> Text(stringResource(R.string.meetings_move_past), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onMove, enabled = check == RescheduleCheck.OK, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.meetings_move_confirm))
            }
        },
        dismissButton = {
            TextButton(onClick = onBack, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_pick_back)) }
        },
    )
}

@Composable
private fun Labelled(label: String, value: String, strong: Boolean = false) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            value,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = if (strong) FontWeight.SemiBold else FontWeight.Normal,
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}

/** The question before a confirmed meeting is cancelled. */
@Composable
fun CancelMeetingDialog(meeting: Meeting, onCancel: () -> Unit, onKeep: () -> Unit) {
    val who = meeting.guestName.ifEmpty { stringResource(R.string.meeting_unknown_guest) }
    AlertDialog(
        onDismissRequest = onKeep,
        title = { Text(stringResource(R.string.meetings_cancel_title, who)) },
        text = { Text(stringResource(R.string.meetings_cancel_body, who)) },
        confirmButton = {
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_cancel_meeting)) }
        },
        dismissButton = {
            TextButton(onClick = onKeep, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_cancel_keep)) }
        },
    )
}

/**
 * Shown after the server accepted a cancel or a move. The server tells nobody, so this says so in its own words and
 * offers the call back through [LocalStartCall] (the same starter as every other call button).
 */
@Composable
fun ChangeNoticeDialog(notice: ChangeNotice, now: Instant, zone: ZoneId, locale: Locale, onDone: () -> Unit) {
    val startCall = LocalStartCall.current
    val startCallOnLine = LocalStartCallOnLine.current
    val who = notice.meeting.guestName.ifEmpty { stringResource(R.string.meeting_unknown_guest) }
    val number = notice.meeting.callerNumber
    val start = MeetingText.parse(notice.meeting.startsAt)
    AlertDialog(
        onDismissRequest = onDone,
        title = {
            Text(stringResource(if (notice.kind == ChangeKind.CANCEL) R.string.meetings_notice_cancelled else R.string.meetings_notice_moved))
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(who, style = MaterialTheme.typography.titleMedium)
                if (notice.kind == ChangeKind.RESCHEDULE && start != null) {
                    Labelled(stringResource(R.string.meetings_move_new), RescheduleRules.dayAndTime(start, now, zone, locale), strong = true)
                }
                Text(notice.text ?: stringResource(R.string.meetings_notice_default), style = MaterialTheme.typography.bodyLarge)
            }
        },
        confirmButton = {
            if (number != null) {
                TextButton(
                    onClick = {
                        onDone()
                        notice.meeting.line?.let { startCallOnLine(number, it.id) } ?: startCall(number)
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.meetings_notice_call_back)) }
            } else {
                TextButton(onClick = onDone, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_notice_done)) }
            }
        },
        dismissButton = if (number != null) {
            { TextButton(onClick = onDone, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.meetings_notice_done)) } }
        } else {
            null
        },
    )
}
