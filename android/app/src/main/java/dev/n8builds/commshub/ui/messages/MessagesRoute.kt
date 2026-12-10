package dev.n8builds.commshub.ui.messages

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.Icon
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
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.history.CallListLoader
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.history.CallerAvatar
import dev.n8builds.commshub.ui.history.FilterChipRow
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.shell.TabChrome
import java.time.ZoneId
import java.util.Locale

/**
 * The Messages tab: every call the owner did not take himself where the caller said something (the receptionist's
 * conversations and recorded voicemails), newest first, and one message opened from the list. It is the call history
 * filtered on the server (`filter=messages`); a message opens in the call screen, which shows a receptionist
 * conversation as a thread and a voicemail with its player first. Opening a message marks it read.
 *
 * [onCallBack] hands a number to the dial pad; null hides the button.
 */
@Composable
fun MessagesRoute(graph: AppGraph, chrome: TabChrome, onCallBack: ((String) -> Unit)?) {
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var filter by rememberSaveable { mutableStateOf(MessageFilter.ALL) }
    val scope = rememberCoroutineScope()
    val loader = remember {
        CallListLoader(
            scope = scope,
            api = graph.messagesApi,
            cache = graph.messagesListCache,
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
        MessagesScreen(
            state = state,
            filter = filter,
            onFilterChange = { filter = it },
            listState = listState,
            chrome = chrome,
            onRefresh = loader::refresh,
            onLoadMore = loader::loadMore,
            onOpen = { openId = it.id },
        )
    } else {
        CallDetailRoute(graph = graph, id = id, onBack = { openId = null }, onSeen = loader::markSeen, onCallBack = onCallBack)
    }
}

/** The inbox itself, stateless so the screenshot tests can draw it. */
@Composable
fun MessagesScreen(
    state: CallListState,
    filter: MessageFilter,
    onFilterChange: (MessageFilter) -> Unit,
    listState: androidx.compose.foundation.lazy.LazyListState,
    chrome: TabChrome,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpen: (CallItem) -> Unit,
) {
    val zone = remember { ZoneId.systemDefault() }
    CallListScreen(
        state = state,
        listState = listState,
        chrome = chrome,
        onRefresh = onRefresh,
        onLoadMore = onLoadMore,
        onOpen = onOpen,
        emptyTitle = R.string.messages_empty_title,
        emptyBody = R.string.messages_empty_body,
        header = {
            FilterChipRow(
                options = MessageFilter.entries,
                selected = filter,
                label = {
                    when (it) {
                        MessageFilter.ALL -> R.string.filter_all
                        MessageFilter.RECEPTIONIST -> R.string.filter_receptionist
                        MessageFilter.VOICEMAIL -> R.string.filter_voicemail
                    }
                },
                onChange = onFilterChange,
            )
        },
        show = filter::matches,
        filteredEmpty = if (filter == MessageFilter.VOICEMAIL) R.string.messages_filter_empty_voicemail else R.string.messages_filter_empty_receptionist,
        row = { call, _, _, locale -> MessageCard(call, zone, locale, onClick = { onOpen(call) }) },
    )
}

/**
 * One message as a card: avatar, who, the clock time, a labeled type ("Receptionist" or "Voicemail") with its own
 * icon, two lines of preview, an unread dot, and the call button.
 */
@Composable
fun MessageCard(call: CallItem, zone: ZoneId, locale: Locale, onClick: () -> Unit) {
    val title = HistoryText.title(call, stringResource(R.string.unknown_caller))
    val time = HistoryText.timeOfDay(call.startedAt, zone, locale)
    val type = MessageText.typeOf(call)
    val typeLabel = stringResource(if (type == MessageType.VOICEMAIL) R.string.message_type_voicemail else R.string.message_type_receptionist)
    val preview = MessageText.preview(call)
    val noPreview = stringResource(if (type == MessageType.VOICEMAIL) R.string.voicemail_no_transcript else R.string.message_no_summary)
    val unread = !call.seen
    val unreadLabel = stringResource(R.string.message_unread)
    val description = buildString {
        if (unread) append(unreadLabel).append(". ")
        append(title).append(". ").append(typeLabel)
        if (time != null) append(", ").append(time)
        append(". ").append(preview ?: noPreview)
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
                    fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (unread) {
                    Box(modifier = Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
                }
            }
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(
                    if (type == MessageType.VOICEMAIL) Icons.Outlined.Voicemail else Icons.Outlined.SupportAgent,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(top = 2.dp).size(18.dp),
                )
                Text(
                    // Non-breaking spaces keep "9:12 AM" whole when a large font wraps the line.
                    listOfNotNull(typeLabel, time?.replace(' ', '\u00A0')).joinToString(" · "),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
            Text(
                preview ?: noPreview,
                style = MaterialTheme.typography.bodyMedium,
                color = if (preview != null) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
