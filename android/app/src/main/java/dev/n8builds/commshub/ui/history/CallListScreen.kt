package dev.n8builds.commshub.ui.history

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.GraphicEq
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.hub.HubError
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/** The recent calls, newest first, with pull to refresh and more as the list is scrolled. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CallListScreen(
    state: CallListState,
    listState: LazyListState,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpen: (CallItem) -> Unit,
    /** The screen's title and its words for an empty list; the voicemail list passes its own. */
    title: Int = R.string.history_title,
    emptyTitle: Int = R.string.history_empty_title,
    emptyBody: Int = R.string.history_empty_body,
    /** How one row looks; null is the call row. */
    row: (@Composable (call: CallItem, now: Instant, zone: ZoneId, locale: Locale) -> Unit)? = null,
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        val mode = CallListReducer.mode(state)
        PullToRefreshBox(
            isRefreshing = state.load == ListLoad.REFRESHING || (state.load == ListLoad.INITIAL && mode is CallListMode.Content),
            onRefresh = onRefresh,
            modifier = Modifier.fillMaxSize().padding(padding),
        ) {
            when (mode) {
                CallListMode.Loading -> Centered {
                    CircularProgressIndicator()
                    Text(
                        stringResource(R.string.history_loading),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                CallListMode.Empty -> Centered {
                    Text(stringResource(emptyTitle), style = MaterialTheme.typography.titleMedium)
                    Text(
                        stringResource(emptyBody),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                is CallListMode.Failed -> Centered {
                    Text(problemText(mode.error), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = onRefresh, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.history_retry))
                    }
                }
                CallListMode.Content -> CallRows(state, listState, onLoadMore, onRefresh, onOpen, row)
            }
        }
    }
}

@Composable
private fun CallRows(
    state: CallListState,
    listState: LazyListState,
    onLoadMore: () -> Unit,
    onRefresh: () -> Unit,
    onOpen: (CallItem) -> Unit,
    row: (@Composable (call: CallItem, now: Instant, zone: ZoneId, locale: Locale) -> Unit)?,
) {
    // The clock is read once per list, so every row of a screen agrees on "today".
    val now = remember { Instant.now() }
    val zone = remember { ZoneId.systemDefault() }
    val locale = LocalConfiguration.current.locales[0]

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

    LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
        val error = state.error
        if (error != null && !state.moreFailed) {
            item(key = "banner") {
                Text(
                    text = stringResource(R.string.history_saved_banner, problemText(error)),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp)
                        .clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.errorContainer)
                        .padding(12.dp),
                )
            }
        }
        items(state.items, key = { it.id }) { call ->
            if (row != null) row(call, now, zone, locale) else CallRow(call, now, zone, locale, onClick = { onOpen(call) })
            HorizontalDivider(modifier = Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
        }
        item(key = "footer") {
            Footer(state, onLoadMore)
        }
    }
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

@Composable
private fun CallRow(call: CallItem, now: Instant, zone: ZoneId, locale: Locale, onClick: () -> Unit) {
    val unknown = stringResource(R.string.unknown_caller)
    val title = HistoryText.title(call, unknown)
    val outcome = outcomeLabel(HistoryText.outcome(call.kind))
    val whenText = HistoryText.whenText(call.startedAt, now, zone, locale)?.let { w ->
        if (w.day == DayKind.YESTERDAY) stringResource(R.string.history_yesterday) else w.label
    }.orEmpty()
    val numberLine = HistoryText.numberLine(call)
    val recording = HistoryText.hasAudio(call)
    val recordingLabel = stringResource(R.string.history_has_recording)
    val newLabel = stringResource(R.string.history_new)
    val spamLabel = stringResource(R.string.history_spam)
    val unseen = !call.seen
    val description = buildString {
        if (unseen) append(newLabel).append(". ")
        append(title).append(". ").append(outcome)
        if (whenText.isNotEmpty()) append(", ").append(whenText)
        if (recording) append(". ").append(recordingLabel)
        if (call.isSpam) append(". ").append(spamLabel)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .heightIn(min = 72.dp)
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .clearAndSetSemantics { contentDescription = description },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .then(if (unseen) Modifier.background(MaterialTheme.colorScheme.primary) else Modifier),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = if (unseen) FontWeight.Bold else null,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                listOfNotNull(numberLine, outcome).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                whenText,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            if (recording) {
                Icon(
                    Icons.Outlined.GraphicEq,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp),
                )
            } else {
                Spacer(Modifier.size(20.dp))
            }
        }
    }
}

@Composable
private fun Centered(content: @Composable () -> Unit) {
    // Scrollable so pull to refresh also works on the empty and error screens.
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        contentPadding = PaddingValues(32.dp),
    ) {
        item { Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) { content() } }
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
