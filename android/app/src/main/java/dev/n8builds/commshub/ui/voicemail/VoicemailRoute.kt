package dev.n8builds.commshub.ui.voicemail

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.history.CallListLoader
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.CallerAvatar
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.shell.TabChrome
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The Voicemail tab: the messages callers left, newest first, and one message opened from the
 * list. It is the call history filtered to voicemails on the server, so it looks and behaves like
 * the Calls list, and a message opens in the same screen with the same player.
 *
 * [onCallBack] hands a number to the dial pad; null hides the button.
 */
@Composable
fun VoicemailRoute(graph: AppGraph, chrome: TabChrome, onCallBack: ((String) -> Unit)?) {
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

    // On the list itself Back is the tab shell's; only an open message is closed here.
    BackHandler(enabled = openId != null) { openId = null }

    val id = openId
    if (id == null) {
        val state by loader.state.collectAsStateWithLifecycle()
        CallListScreen(
            state = state,
            listState = listState,
            chrome = chrome,
            onRefresh = loader::refresh,
            onLoadMore = loader::loadMore,
            onOpen = { openId = it.id },
            emptyTitle = R.string.voicemail_empty_title,
            emptyBody = R.string.voicemail_empty_body,
            row = { call, _, zone, locale ->
                VoicemailCard(
                    call = call,
                    time = HistoryText.timeOfDay(call.startedAt, zone, locale),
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
            },
        )
    } else {
        CallDetailRoute(graph = graph, id = id, onBack = { openId = null }, onSeen = loader::markSeen, onCallBack = onCallBack)
    }
}

/** One voicemail as a card: who, how long and when, the start of the words, and "Mark heard" while it is new. */
@Composable
fun VoicemailCard(
    call: CallItem,
    time: String?,
    onClick: () -> Unit,
    onMarkHeard: () -> Unit,
) {
    val title = HistoryText.title(call, stringResource(R.string.unknown_caller))
    val length = VoicemailText.length(call)
    val preview = VoicemailText.preview(call.voicemailTranscript)
    val unheard = !call.seen
    val newLabel = stringResource(R.string.history_new)
    val noWords = stringResource(R.string.voicemail_no_transcript)
    val details = listOfNotNull(length, time).joinToString(" · ")
    val description = buildString {
        if (unheard) append(newLabel).append(". ")
        append(title)
        if (time != null) append(", ").append(time)
        if (length != null) append(", ").append(length)
        append(". ").append(preview ?: noWords)
    }
    CardRow(
        leading = { CallerAvatar(call) },
        onClick = onClick,
        trailing = { CallIconButton(number = call.from, label = title) },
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
                    fontWeight = if (unheard) FontWeight.Bold else FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (unheard) {
                    Box(modifier = Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
                }
            }
            if (details.isNotEmpty()) {
                Text(
                    details,
                    style = MaterialTheme.typography.bodyLarge,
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
            AssistChip(
                onClick = onMarkHeard,
                label = { Text(stringResource(R.string.voicemail_mark_heard)) },
                modifier = Modifier.padding(top = 6.dp).heightIn(min = 40.dp),
            )
        }
    }
}
