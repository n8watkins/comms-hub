package dev.n8builds.commshub.ui.meetings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.ui.components.AvatarIcon
import dev.n8builds.commshub.ui.components.AvatarLetter
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.components.SectionHeading
import dev.n8builds.commshub.ui.history.ListLoad
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.shell.TabChrome
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The upcoming meetings the receptionist booked, as cards under day headings, soonest first, with pull to
 * refresh. It sits in the Calls tab (the "Meetings" chip, in [header]) and is read-only: a tap opens the
 * call that produced the meeting, the phone button calls the guest.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MeetingsScreen(
    state: MeetingsState,
    listState: LazyListState,
    chrome: TabChrome,
    onRefresh: () -> Unit,
    onOpenCall: (String) -> Unit,
    header: @Composable () -> Unit = {},
    /** The clock for "today" and "tomorrow"; fixed by the screenshot tests. */
    now: Instant = remember { Instant.now() },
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
                MeetingsMode.Loading -> Centered(header) {
                    CircularProgressIndicator()
                    Text(
                        stringResource(R.string.meetings_loading),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                MeetingsMode.Empty -> Centered(header) {
                    Text(stringResource(R.string.meetings_empty_title), style = MaterialTheme.typography.titleMedium)
                    Text(
                        stringResource(R.string.meetings_empty_body),
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                is MeetingsMode.Failed -> Centered(header) {
                    Text(problemText(mode.error), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = onRefresh, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.history_retry))
                    }
                }
                MeetingsMode.Content -> MeetingRows(state, listState, header, now, onOpenCall)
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
    header: @Composable () -> Unit,
    now: Instant,
    onOpenCall: (String) -> Unit,
) {
    val zone = remember { ZoneId.systemDefault() }
    val locale = LocalConfiguration.current.locales[0]
    val today = stringResource(R.string.history_today)
    val tomorrow = stringResource(R.string.meetings_tomorrow)
    val undated = stringResource(R.string.meetings_undated)
    val entries = remember(state.items, now, zone, locale, today, tomorrow, undated) {
        val out = ArrayList<Entry>(state.items.size + 6)
        var last: MeetingDay? = null
        for (meeting in state.items) {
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
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
        item(key = "header") { header() }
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
                is Entry.Item -> MeetingCard(entry.meeting, zone, locale, onOpenCall)
            }
        }
    }
}

/** A card of the meetings list: avatar, who, when and how long, what it is about, and a call button. */
@Composable
private fun MeetingCard(meeting: Meeting, zone: ZoneId, locale: Locale, onOpenCall: (String) -> Unit) {
    val title = meeting.guestName.ifEmpty { stringResource(R.string.meeting_unknown_guest) }
    val time = MeetingText.timeOfDay(meeting.startsAt, zone, locale)
    val length = MeetingText.length(meeting)
    // A call is the default and the phone button says it; only an in-person meeting is called out, on its own line.
    val inPerson = meeting.kind == MeetingKind.IN_PERSON
    val inPersonText = stringResource(R.string.meeting_kind_in_person)
    // Non-breaking spaces keep "45 min" and "3:30 PM" whole when a large font wraps the line.
    val whenLine = listOfNotNull(time, length).joinToString(" · ") { it.replace(' ', '\u00A0') }
    val hold = meeting.status == MeetingStatus.PENDING
    val holdText = stringResource(R.string.meeting_hold)
    val description = buildString {
        append(title)
        if (whenLine.isNotEmpty()) append(". ").append(whenLine)
        if (inPerson) append(". ").append(inPersonText)
        if (meeting.reason != null) append(". ").append(meeting.reason)
        if (hold) append(". ").append(holdText)
    }
    val callId = meeting.callId
    CardRow(
        leading = {
            val letter = title.trim().firstOrNull()?.takeIf { it.isLetter() }?.uppercaseChar()?.toString()
            if (letter != null && meeting.guestName.isNotEmpty()) AvatarLetter(letter) else AvatarIcon(Icons.Outlined.Event)
        },
        onClick = callId?.let { id -> { onOpenCall(id) } },
        trailing = { CallIconButton(number = meeting.callerNumber, label = title) },
    ) {
        Column(
            modifier = Modifier.clearAndSetSemantics { contentDescription = description },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                title,
                fontSize = 20.sp,
                lineHeight = 26.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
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
            if (hold) {
                Text(holdText, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.tertiary)
            }
        }
    }
}

@Composable
private fun Centered(header: @Composable () -> Unit, content: @Composable () -> Unit) {
    // Scrollable so pull to refresh also works on the empty and error screens.
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        contentPadding = PaddingValues(bottom = 32.dp),
    ) {
        item { header() }
        item {
            Column(
                modifier = Modifier.padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) { content() }
        }
    }
}
