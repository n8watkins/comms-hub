package dev.n8builds.commshub.ui.history

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.CallMade
import androidx.compose.material.icons.automirrored.outlined.CallMissed
import androidx.compose.material.icons.automirrored.outlined.CallReceived
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.GraphicEq
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Voicemail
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
import androidx.compose.runtime.derivedStateOf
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.components.AvatarIcon
import dev.n8builds.commshub.ui.components.AvatarLetter
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.components.LineBadge
import dev.n8builds.commshub.ui.components.shownLineDescription
import dev.n8builds.commshub.ui.components.SectionHeading
import dev.n8builds.commshub.ui.shell.TabChrome
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The calls (or the voicemails) as cards grouped under day headings, newest first, with pull to refresh and
 * more as the list is scrolled.
 *
 * [header] scrolls with the list and stays visible while it is loading, empty or failed (the Calls tab keeps its
 * connection status, update card and filter chips there). [filter] narrows the pages loaded so far.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CallListScreen(
    state: CallListState,
    listState: LazyListState,
    chrome: TabChrome,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpen: (CallItem) -> Unit,
    /** The words for an empty list; the voicemail list passes its own. */
    emptyTitle: Int = R.string.history_empty_title,
    emptyBody: Int = R.string.history_empty_body,
    header: @Composable () -> Unit = {},
    /** Which of the loaded calls to show; the chips above the list narrow it. */
    show: (CallItem) -> Boolean = { true },
    /** What the list says when the chips leave nothing. */
    filteredEmpty: Int = R.string.filter_empty_missed,
    /** How one row looks; null is the call card. */
    row: (@Composable (call: CallItem, now: Instant, zone: ZoneId, locale: Locale) -> Unit)? = null,
) {
    Scaffold(
        topBar = chrome.topBar,
        bottomBar = chrome.bottomBar,
        snackbarHost = chrome.snackbarHost,
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        val mode = CallListReducer.mode(state)
        // The spinner shows only for a refresh the owner pulled for. Loads the app starts itself
        // (opening a tab, coming back to the app) update the list quietly.
        val busy = state.load == ListLoad.REFRESHING || (state.load == ListLoad.INITIAL && mode is CallListMode.Content)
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
                CallListMode.Loading -> Centered(header) {
                    CircularProgressIndicator()
                    Text(
                        stringResource(R.string.history_loading),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                CallListMode.Empty -> Centered(header) {
                    Text(stringResource(emptyTitle), style = MaterialTheme.typography.titleMedium)
                    Text(
                        stringResource(emptyBody),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                is CallListMode.Failed -> Centered(header) {
                    Text(problemText(mode.error), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = onRefresh, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.history_retry))
                    }
                }
                CallListMode.Content -> CallRows(state, listState, header, show, filteredEmpty, onLoadMore, onOpen, row)
            }
        }
    }
}

/** One item of the list: a day heading or a call. */
private sealed interface Entry {
    data class Heading(val key: String, val text: String) : Entry
    data class Call(val item: CallItem) : Entry
}

@Composable
private fun CallRows(
    state: CallListState,
    listState: LazyListState,
    header: @Composable () -> Unit,
    show: (CallItem) -> Boolean,
    filteredEmpty: Int,
    onLoadMore: () -> Unit,
    onOpen: (CallItem) -> Unit,
    row: (@Composable (call: CallItem, now: Instant, zone: ZoneId, locale: Locale) -> Unit)?,
) {
    // The clock is read once per list, so every row of a screen agrees on "today".
    val now = remember { Instant.now() }
    val zone = remember { ZoneId.systemDefault() }
    val locale = LocalConfiguration.current.locales[0]
    val today = stringResource(R.string.history_today)
    val yesterday = stringResource(R.string.history_yesterday)
    val shown = remember(state.items, show) { state.items.filter(show) }
    val entries = remember(shown, now, zone, locale, today, yesterday) {
        groupByDay(shown, now, zone, locale, today, yesterday)
    }

    val nearEnd by remember(listState) {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            info.totalItemsCount > 0 && last >= info.totalItemsCount - LOAD_MORE_AHEAD
        }
    }
    LaunchedEffect(nearEnd, state.nextCursor, state.load, state.error) {
        if (nearEnd && CallListReducer.canLoadMore(state)) onLoadMore()
    }

    LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
        item(key = "header") { header() }
        val error = state.error
        if (error != null && !state.moreFailed) {
            item(key = "banner") {
                Text(
                    text = stringResource(R.string.history_saved_banner, problemText(error)),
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
        if (shown.isEmpty()) {
            item(key = "filter-empty") {
                Text(
                    stringResource(filteredEmpty),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth().padding(32.dp),
                )
            }
        }
        items(entries, key = { if (it is Entry.Call) it.item.id else (it as Entry.Heading).key }) { entry ->
            when (entry) {
                is Entry.Heading -> SectionHeading(entry.text)
                is Entry.Call -> if (row != null) {
                    row(entry.item, now, zone, locale)
                } else {
                    CallCard(entry.item, zone, locale, onClick = { onOpen(entry.item) })
                }
            }
        }
        item(key = "footer") {
            Footer(state, onLoadMore)
        }
    }
}

private fun groupByDay(
    calls: List<CallItem>,
    now: Instant,
    zone: ZoneId,
    locale: Locale,
    today: String,
    yesterday: String,
): List<Entry> {
    val out = ArrayList<Entry>(calls.size + 8)
    var lastDay: DayGroup? = null
    for (call in calls) {
        val day = HistoryText.dayOf(call.startedAt, now, zone)
        if (day != null && day.date != lastDay?.date) {
            val text = when (day.kind) {
                DayKind.TODAY -> today
                DayKind.YESTERDAY -> yesterday
                else -> HistoryText.dateHeading(day.date, now, zone, locale)
            }
            out += Entry.Heading("day-${day.date}", text)
            lastDay = day
        }
        out += Entry.Call(call)
    }
    return out
}

@Composable
private fun Footer(state: CallListState, onLoadMore: () -> Unit) {
    Box(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), contentAlignment = Alignment.Center) {
        when {
            state.load == ListLoad.MORE -> CircularProgressIndicator(modifier = Modifier.size(24.dp))
            state.moreFailed -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    stringResource(R.string.history_more_failed),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = onLoadMore, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.history_retry))
                }
            }
            state.nextCursor != null && !state.showingSaved -> TextButton(onClick = onLoadMore, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.history_load_more))
            }
        }
    }
}

/** The big type of a card's first line: a name or a number, as in the phone's own call list. */
internal val CardTitleSize = 20.sp

/** A card of the calls list: avatar, who, a direction arrow with how it went and when, and a call button. */
@Composable
private fun CallCard(call: CallItem, zone: ZoneId, locale: Locale, onClick: () -> Unit) {
    val title = HistoryText.title(call, stringResource(R.string.unknown_caller))
    val outcome = outcomeLabel(HistoryText.outcome(call.kind))
    val time = HistoryText.timeOfDay(call.startedAt, zone, locale)
    val direction = HistoryText.direction(call.kind)
    val missed = direction == Direction.MISSED
    val recording = HistoryText.hasAudio(call)
    val unseen = !call.seen
    val lineDescription = shownLineDescription(call.line)
    val description = buildString {
        if (unseen) append(stringResource(R.string.history_new)).append(". ")
        append(title).append(". ").append(outcome)
        if (time != null) append(", ").append(time)
        if (lineDescription != null) append(". ").append(lineDescription)
        if (recording) append(". ").append(stringResource(R.string.history_has_recording))
        if (call.isSpam) append(". ").append(stringResource(R.string.history_spam))
    }
    CardRow(
        leading = { CallAvatar(call) },
        onClick = onClick,
        trailing = { CallIconButton(number = call.from, label = title, line = call.line) },
    ) {
        Column(
            modifier = Modifier.clearAndSetSemantics { contentDescription = description },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    title,
                    fontSize = CardTitleSize,
                    lineHeight = 26.sp,
                    fontWeight = if (unseen) FontWeight.Bold else FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (unseen) {
                    Box(modifier = Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
                }
            }
            val lineColor = if (missed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(directionIcon(direction), contentDescription = null, tint = lineColor, modifier = Modifier.padding(top = 3.dp).size(18.dp))
                Text(
                    listOfNotNull(outcome, time).joinToString(" · "),
                    style = MaterialTheme.typography.bodyLarge,
                    color = lineColor,
                    // Two lines, so a long outcome ("Handled by the receptionist") or a large font wraps instead of cutting the time.
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                // A voicemail's recording is what the card already says; the icon marks the other recordings.
                if (recording && call.kind != CallKind.VOICEMAIL) {
                    Icon(
                        Icons.Outlined.GraphicEq,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(top = 3.dp).size(18.dp),
                    )
                }
            }
            // The line the call came in on (or went out from): shown only while the account has two or more lines.
            LineBadge(call.line, modifier = Modifier.padding(top = 2.dp))
        }
    }
}

/** The avatar of a call card: a voicemail icon for voicemails, else the caller's initial, else a person for numbers. */
@Composable
private fun CallAvatar(call: CallItem) {
    val letter = HistoryText.avatarLetter(call)
    when {
        call.kind == CallKind.VOICEMAIL -> AvatarIcon(Icons.Outlined.Voicemail, tinted = true)
        letter != null -> AvatarLetter(letter)
        else -> AvatarIcon(Icons.Outlined.Person)
    }
}

/** The avatar for rows that are all of one kind (the voicemail list): the initial, else a person. */
@Composable
internal fun CallerAvatar(call: CallItem) {
    val letter = HistoryText.avatarLetter(call)
    if (letter != null) AvatarLetter(letter) else AvatarIcon(Icons.Outlined.Person)
}

internal fun directionIcon(direction: Direction) = when (direction) {
    Direction.INCOMING -> Icons.AutoMirrored.Outlined.CallReceived
    Direction.OUTGOING -> Icons.AutoMirrored.Outlined.CallMade
    Direction.MISSED -> Icons.AutoMirrored.Outlined.CallMissed
    Direction.BLOCKED -> Icons.Outlined.Block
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

@Composable
internal fun outcomeLabel(outcome: Outcome): String = stringResource(
    when (outcome) {
        Outcome.ANSWERED -> R.string.outcome_answered
        Outcome.MISSED -> R.string.outcome_missed
        Outcome.VOICEMAIL -> R.string.outcome_voicemail
        Outcome.RECEPTIONIST -> R.string.outcome_receptionist
        Outcome.BLOCKED -> R.string.outcome_blocked
        Outcome.OUTGOING -> R.string.outcome_outgoing
        Outcome.OTHER -> R.string.outcome_other
    },
)

@Composable
internal fun problemText(error: HubError): String = stringResource(
    when (HistoryText.problem(error)) {
        ProblemKind.OFFLINE -> R.string.history_error_offline
        ProblemKind.UNREACHABLE -> R.string.history_error_unreachable
        ProblemKind.OTHER -> R.string.history_error_other
    },
)

private const val LOAD_MORE_AHEAD = 5
