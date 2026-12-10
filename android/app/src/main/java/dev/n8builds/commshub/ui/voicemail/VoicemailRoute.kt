package dev.n8builds.commshub.ui.voicemail

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.history.CallListLoader
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.history.HistoryText
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The voicemail section: the messages callers left, newest first, and one message opened from the
 * list. It is the call history filtered to voicemails on the server, so it looks and behaves like
 * the Calls list, and a message opens in the same screen with the same player.
 *
 * [onCallBack] hands a number to the dial pad; null hides the button.
 */
@Composable
fun VoicemailRoute(graph: AppGraph, onClose: () -> Unit, onCallBack: ((String) -> Unit)?) {
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val loader = remember {
        CallListLoader(
            scope = scope,
            api = graph.voicemailApi,
            cache = graph.voicemailListCache,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
    LaunchedEffect(loader) { loader.start() }
    val listState = rememberLazyListState()

    BackHandler {
        if (openId != null) openId = null else onClose()
    }

    val id = openId
    if (id == null) {
        val state by loader.state.collectAsStateWithLifecycle()
        CallListScreen(
            state = state,
            listState = listState,
            onBack = onClose,
            onRefresh = loader::refresh,
            onLoadMore = loader::loadMore,
            onOpen = { openId = it.id },
            title = R.string.voicemail_title,
            emptyTitle = R.string.voicemail_empty_title,
            emptyBody = R.string.voicemail_empty_body,
            row = { call, now, zone, locale ->
                VoicemailRow(
                    call = call,
                    now = now,
                    zone = zone,
                    locale = locale,
                    onClick = { openId = call.id },
                    onMarkHeard = {
                        scope.launch {
                            val session = graph.sessionStore.load() ?: return@launch
                            when (val result = graph.callHistoryApi.markSeen(session, call.id)) {
                                is HubResult.Ok -> loader.markSeen(call.id)
                                // A failure leaves the message marked new, which is what the server still says.
                                is HubResult.Failed -> if (result.error == HubError.SessionRevoked) graph.sessionRevokedByServer()
                            }
                        }
                    },
                )
                HorizontalDivider(modifier = Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
            },
        )
    } else {
        CallDetailRoute(graph = graph, id = id, onBack = { openId = null }, onSeen = loader::markSeen, onCallBack = onCallBack)
    }
}

@Composable
private fun VoicemailRow(
    call: CallItem,
    now: Instant,
    zone: ZoneId,
    locale: Locale,
    onClick: () -> Unit,
    onMarkHeard: () -> Unit,
) {
    val title = HistoryText.title(call, stringResource(R.string.unknown_caller))
    val whenText = HistoryText.whenText(call.startedAt, now, zone, locale)?.let { w ->
        if (w.day == DayKind.YESTERDAY) stringResource(R.string.history_yesterday) else w.label
    }.orEmpty()
    val length = VoicemailText.length(call)
    val preview = VoicemailText.preview(call.voicemailTranscript)
    val unheard = !call.seen
    val newLabel = stringResource(R.string.history_new)
    val noWords = stringResource(R.string.voicemail_no_transcript)
    val details = listOfNotNull(HistoryText.numberLine(call), length).joinToString(" · ")
    val description = buildString {
        if (unheard) append(newLabel).append(". ")
        append(title)
        if (whenText.isNotEmpty()) append(", ").append(whenText)
        if (length != null) append(", ").append(length)
        append(". ").append(preview ?: noWords)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .heightIn(min = 72.dp)
            .padding(start = 16.dp, top = 12.dp, bottom = 12.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .then(if (unheard) Modifier.background(MaterialTheme.colorScheme.primary) else Modifier),
        )
        Column(
            modifier = Modifier.weight(1f).clearAndSetSemantics { contentDescription = description },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = if (unheard) FontWeight.Bold else null,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(whenText, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
            if (details.isNotEmpty()) {
                Text(
                    details,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                preview ?: noWords,
                style = MaterialTheme.typography.bodyMedium,
                color = if (preview != null) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (unheard) {
            TextButton(onClick = onMarkHeard, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.voicemail_mark_heard))
            }
        }
    }
}
