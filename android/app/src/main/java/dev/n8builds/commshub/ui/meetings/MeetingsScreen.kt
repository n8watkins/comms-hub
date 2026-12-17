package dev.n8builds.commshub.ui.meetings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.Place
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.ui.components.AvatarIcon
import dev.n8builds.commshub.ui.components.AvatarLetter
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.components.LineMark
import dev.n8builds.commshub.ui.components.shownLineDescription
import dev.n8builds.commshub.ui.components.SectionHeading
import dev.n8builds.commshub.ui.history.ListLoad
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.shell.TabChrome
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The Meetings tab: a schedule. Holds waiting for the owner's OK come first, each with Confirm and Decline (the same
 * actions as the links in the summary email); under them the confirmed meetings still to come, under day headings,
 * soonest first. A tap on a card opens the call that produced the meeting, and the phone button calls the guest.
 * Pull to refresh; loads the app starts itself are quiet.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MeetingsScreen(
    state: MeetingsState,
    listState: LazyListState,
    chrome: TabChrome,
    onRefresh: () -> Unit,
    onOpenCall: (String) -> Unit,
    onConfirm: (Meeting) -> Unit,
    onDecline: (Meeting) -> Unit,
    /** The clock for "today" and "tomorrow"; fixed by the screenshot tests. */
    now: Instant = remember { Instant.now() },
    /** A hold whose Decline was tapped on its notification: the decline question opens for it at once. */
    declineRequest: Meeting? = null,
    onDeclineRequestShown: () -> Unit = {},
    /** Cancel a confirmed meeting (the screen has already asked). */
    onCancelMeeting: (Meeting) -> Unit = {},
    /** Move a confirmed meeting to a new start (the screen has already shown old and new time). */
    onReschedule: (Meeting, Instant) -> Unit = { _, _ -> },
    /** The owner closed the "caller is not told" notice. */
    onDismissNotice: () -> Unit = {},
) {
    Scaffold(
        topBar = chrome.topBar,
        bottomBar = chrome.bottomBar,
        snackbarHost = chrome.snackbarHost,
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        val mode = MeetingsReducer.mode(state)
        // The spinner shows only for a refresh the owner pulled for; loads the app starts itself are quiet.
        val busy = state.load == ListLoad.REFRESHING || (state.load == ListLoad.INITIAL && mode is MeetingsMode.Content)
        var pulled by remember { mutableStateOf(false) }
        LaunchedEffect(busy) { if (!busy) pulled = false }
        PullToRefreshBox(
            isRefreshing = pulled && busy,
            onRefresh = {
                pulled = true
                onRefresh()
            },
            modifier = Modifier.fillMaxSize().padding(padding),
        ) {
            when (mode) {
                MeetingsMode.Loading -> Centered {
                    CircularProgressIndicator()
                    Text(
                        stringResource(R.string.meetings_loading),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                MeetingsMode.Empty -> Centered {
                    Text(stringResource(R.string.meetings_empty_title), style = MaterialTheme.typography.titleMedium)
                    Text(
                        stringResource(R.string.meetings_empty_body),
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                is MeetingsMode.Failed -> Centered {
                    Text(problemText(mode.error), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = onRefresh, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.history_retry))
                    }
                }
                MeetingsMode.Content -> MeetingRows(state, listState, now, onOpenCall, onConfirm, onDecline, declineRequest, onDeclineRequestShown, onCancelMeeting, onReschedule, onDismissNotice)
            }
        }
    }
}

private sealed interface Entry {
    data class Heading(val key: String, val text: String) : Entry
    data class Item(val meeting: Meeting) : Entry
}

@Composable
private fun MeetingRows(
    state: MeetingsState,
    listState: LazyListState,
    now: Instant,
    onOpenCall: (String) -> Unit,
    onConfirm: (Meeting) -> Unit,
    onDecline: (Meeting) -> Unit,
    declineRequest: Meeting?,
    onDeclineRequestShown: () -> Unit,
    onCancelMeeting: (Meeting) -> Unit,
    onReschedule: (Meeting, Instant) -> Unit,
    onDismissNotice: () -> Unit,
) {
    val zone = remember { ZoneId.systemDefault() }
    val locale = LocalConfiguration.current.locales[0]
    val today = stringResource(R.string.history_today)
    val tomorrow = stringResource(R.string.meetings_tomorrow)
    val undated = stringResource(R.string.meetings_undated)
    val waiting = stringResource(R.string.meetings_waiting_heading)
    val entries = remember(state.items, now, zone, locale, today, tomorrow, undated, waiting) {
        val out = ArrayList<Entry>(state.items.size + 6)
        if (state.holds.isNotEmpty()) {
            out += Entry.Heading("waiting", waiting)
            state.holds.forEach { out += Entry.Item(it) }
        }
        var last: MeetingDay? = null
        for (meeting in state.upcoming) {
            val day = MeetingText.dayOf(meeting.startsAt, now, zone)
            if (day != last) {
                val text = when (day) {
                    MeetingDay.Today -> today
                    MeetingDay.Tomorrow -> tomorrow
                    MeetingDay.Undated -> undated
                    is MeetingDay.On -> MeetingText.dateHeading(day.date, now, zone, locale)
                }
                out += Entry.Heading("day-$day", text)
                last = day
            }
            out += Entry.Item(meeting)
        }
        out
    }
    var declining by remember { mutableStateOf<Meeting?>(null) }
    var cancelling by remember { mutableStateOf<Meeting?>(null) }
    var moving by remember { mutableStateOf<MoveStep?>(null) }
    LaunchedEffect(declineRequest) {
        if (declineRequest != null) {
            declining = declineRequest
            onDeclineRequestShown()
        }
    }
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
        val error = state.error
        if (error != null) {
            item(key = "banner") {
                Text(
                    text = stringResource(R.string.meetings_saved_banner, problemText(error)),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 4.dp)
                        .clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.errorContainer)
                        .padding(12.dp),
                )
            }
        }
        items(entries, key = { if (it is Entry.Item) "m-${it.meeting.id}" else (it as Entry.Heading).key }) { entry ->
            when (entry) {
                is Entry.Heading -> SectionHeading(entry.text)
                is Entry.Item -> MeetingCard(
                    meeting = entry.meeting,
                    zone = zone,
                    locale = locale,
                    deciding = entry.meeting.id in state.deciding,
                    failure = state.failure?.takeIf { it.id == entry.meeting.id },
                    onOpenCall = onOpenCall,
                    onConfirm = { onConfirm(entry.meeting) },
                    onDecline = { declining = entry.meeting },
                    changing = entry.meeting.id in state.changing,
                    changeFailure = state.changeFailure?.takeIf { it.id == entry.meeting.id },
                    onReschedule = { moving = MoveStep.Day(entry.meeting) },
                    onCancelMeeting = { cancelling = entry.meeting },
                )
            }
        }
    }
    cancelling?.let { meeting ->
        CancelMeetingDialog(
            meeting = meeting,
            onCancel = {
                cancelling = null
                onCancelMeeting(meeting)
            },
            onKeep = { cancelling = null },
        )
    }
    moving?.let { step ->
        MoveFlow(
            step = step,
            now = now,
            zone = zone,
            locale = locale,
            onStep = { moving = it },
            onMove = { meeting, start ->
                moving = null
                onReschedule(meeting, start)
            },
        )
    }
    state.notice?.let { notice -> ChangeNoticeDialog(notice, now, zone, locale, onDone = onDismissNotice) }
    // Declining releases the hold, so it asks first, like blocking a number does.
    declining?.let { meeting ->
        val who = meeting.guestName.ifEmpty { stringResource(R.string.meeting_unknown_guest) }
        AlertDialog(
            onDismissRequest = { declining = null },
            title = { Text(stringResource(R.string.meetings_decline_title, who)) },
            text = { Text(stringResource(R.string.meetings_decline_body, who)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        declining = null
                        onDecline(meeting)
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.meetings_decline)) }
            },
            dismissButton = {
                TextButton(onClick = { declining = null }, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.meetings_decline_cancel))
                }
            },
        )
    }
}

/**
 * A card of the schedule: avatar, who, when and how long, what it is about, and a call button. A hold waiting for the
 * owner also carries Confirm and Decline under the text.
 */
@Composable
private fun MeetingCard(
    meeting: Meeting,
    zone: ZoneId,
    locale: Locale,
    deciding: Boolean,
    failure: DecisionFailure?,
    onOpenCall: (String) -> Unit,
    onConfirm: () -> Unit,
    onDecline: () -> Unit,
    changing: Boolean,
    changeFailure: ChangeFailure?,
    onReschedule: () -> Unit,
    onCancelMeeting: () -> Unit,
) {
    val title = meeting.guestName.ifEmpty { stringResource(R.string.meeting_unknown_guest) }
    val time = MeetingText.timeOfDay(meeting.startsAt, zone, locale)
    val length = MeetingText.length(meeting)
    // A call is the default and the phone button says it; only an in-person meeting is called out, on its own line.
    val inPerson = meeting.kind == MeetingKind.IN_PERSON
    val inPersonText = stringResource(R.string.meeting_kind_in_person)
    // Non-breaking spaces keep "45 min" and "3:30 PM" whole when a large font wraps the line.
    val whenLine = listOfNotNull(time, length).joinToString(" · ") { it.replace(' ', ' ') }
    val hold = meeting.status == dev.n8builds.commshub.data.MeetingStatus.PENDING
    val description = buildString {
        append(title)
        if (whenLine.isNotEmpty()) append(". ").append(whenLine)
        if (inPerson) append(". ").append(inPersonText)
        if (meeting.reason != null) append(". ").append(meeting.reason)
        shownLineDescription(meeting.line)?.let { append(". ").append(it) }
    }
    val callId = meeting.callId
    CardRow(
        leading = {
            val letter = title.trim().firstOrNull()?.takeIf { it.isLetter() }?.uppercaseChar()?.toString()
            if (letter != null && meeting.guestName.isNotEmpty()) AvatarLetter(letter) else AvatarIcon(Icons.Outlined.Event)
        },
        onClick = callId?.let { id -> { onOpenCall(id) } },
        trailing = { CallIconButton(number = meeting.callerNumber, label = title, line = meeting.line) },
        footer = when {
            hold -> {
                { HoldActions(title, deciding, failure, onConfirm, onDecline) }
            }
            meeting.status == dev.n8builds.commshub.data.MeetingStatus.CONFIRMED -> {
                { ConfirmedActions(title, changing, changeFailure, onReschedule, onCancelMeeting) }
            }
            else -> null
        },
    ) {
        Column(
            modifier = Modifier.clearAndSetSemantics { contentDescription = description },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    title,
                    fontSize = 20.sp,
                    lineHeight = 26.sp,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                LineMark(meeting.line)
            }
            if (whenLine.isNotEmpty()) {
                Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(
                        Icons.Outlined.Event,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 3.dp).size(18.dp),
                    )
                    Text(
                        whenLine,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
            }
            if (inPerson) {
                Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(
                        Icons.Outlined.Place,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 3.dp).size(18.dp),
                    )
                    Text(inPersonText, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (meeting.reason != null) {
                Text(
                    meeting.reason,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** Confirm and Decline under a hold, and the reason when the last try did not go through. */
@Composable
private fun HoldActions(
    who: String,
    deciding: Boolean,
    failure: DecisionFailure?,
    onConfirm: () -> Unit,
    onDecline: () -> Unit,
) {
    val confirmDescription = stringResource(R.string.meetings_confirm_description, who)
    val declineDescription = stringResource(R.string.meetings_decline_description, who)
    Column(
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(
                onClick = onConfirm,
                enabled = !deciding,
                contentPadding = PaddingValues(horizontal = 12.dp),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics { contentDescription = confirmDescription },
            ) {
                Text(stringResource(if (deciding) R.string.meetings_working else R.string.meetings_confirm), maxLines = 1)
            }
            OutlinedButton(
                onClick = onDecline,
                enabled = !deciding,
                contentPadding = PaddingValues(horizontal = 12.dp),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics { contentDescription = declineDescription },
            ) {
                Text(stringResource(R.string.meetings_decline), maxLines = 1)
            }
        }
        if (failure != null) {
            Text(
                stringResource(R.string.meetings_decision_failed, MeetingText.refusal(failure.error) ?: problemText(failure.error)),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

/** Reschedule and Cancel meeting under a confirmed meeting, and the reason when the last try did not go through. */
@Composable
private fun ConfirmedActions(
    who: String,
    changing: Boolean,
    failure: ChangeFailure?,
    onReschedule: () -> Unit,
    onCancel: () -> Unit,
) {
    val rescheduleDescription = stringResource(R.string.meetings_reschedule_description, who)
    val cancelDescription = stringResource(R.string.meetings_cancel_description, who)
    Column(
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(modifier = Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedButton(
                onClick = onReschedule,
                enabled = !changing,
                contentPadding = PaddingValues(horizontal = 12.dp),
                modifier = Modifier.weight(1f).fillMaxHeight().heightIn(min = 48.dp).semantics { contentDescription = rescheduleDescription },
            ) {
                Text(stringResource(if (changing) R.string.meetings_working else R.string.meetings_reschedule), textAlign = TextAlign.Center)
            }
            OutlinedButton(
                onClick = onCancel,
                enabled = !changing,
                contentPadding = PaddingValues(horizontal = 12.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                modifier = Modifier.weight(1f).fillMaxHeight().heightIn(min = 48.dp).semantics { contentDescription = cancelDescription },
            ) {
                Text(stringResource(R.string.meetings_cancel_meeting), textAlign = TextAlign.Center)
            }
        }
        if (failure != null) {
            // The server's own sentence already says nothing was changed.
            val serverSentence = MeetingText.refusal(failure.error)
            Text(
                serverSentence ?: stringResource(R.string.meetings_change_failed, problemText(failure.error)),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}

@Composable
private fun Centered(content: @Composable () -> Unit) {
    // Scrollable so pull to refresh also works on the empty and error screens.
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        contentPadding = PaddingValues(32.dp),
    ) {
        item {
            Column(
                modifier = Modifier.padding(top = 48.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) { content() }
        }
    }
}
