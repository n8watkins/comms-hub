package dev.n8builds.commshub.ui.messages

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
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
import dev.n8builds.commshub.notify.OpenTarget
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.data.LineFilter
import dev.n8builds.commshub.ui.components.LineMark
import dev.n8builds.commshub.ui.components.shownLineDescription
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.history.CallListLoader
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.history.CallerAvatar
import dev.n8builds.commshub.ui.history.FilterChipRow
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.people.LocalOpenPerson
import dev.n8builds.commshub.ui.search.SearchEntry
import dev.n8builds.commshub.ui.texts.ConversationsLoader
import dev.n8builds.commshub.ui.texts.InboxScreen
import dev.n8builds.commshub.ui.texts.PersonAvatarButton
import dev.n8builds.commshub.ui.search.SearchRoute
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
fun MessagesRoute(
    graph: AppGraph,
    chrome: TabChrome,
    loader: CallListLoader,
    listState: LazyListState,
    onCallBack: ((String) -> Unit)?,
    /** The conversations while texting is on; null while it is off (no Texts chip, no texting request). */
    conversations: ConversationsLoader? = null,
    /** The line id the lists are narrowed to, or null for all lines (the top bar's filter). */
    lineFilter: String? = null,
) {
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var chosenFilter by rememberSaveable { mutableStateOf(MessageFilter.ALL) }
    // Texting switched off while Texts was chosen: back to All.
    val filter = if (conversations == null && chosenFilter == MessageFilter.TEXTS) MessageFilter.ALL else chosenFilter
    var searching by rememberSaveable { mutableStateOf(false) }
    val openPerson = LocalOpenPerson.current
    // The loader and the scroll position belong to the main screen; showing the tab again refreshes quietly.
    LaunchedEffect(loader) { loader.show() }
    LaunchedEffect(conversations) { conversations?.show() }
    // A tapped message notification opens that message; a text notification without a person opens the texts.
    val opening by graph.notificationOpens.pending.collectAsStateWithLifecycle()
    LaunchedEffect(opening) {
        when (val target = opening) {
            is OpenTarget.Message -> {
                openId = target.callId
                graph.notificationOpens.consume(target)
            }
            is OpenTarget.Texts -> if (target.number == null) {
                openId = null
                searching = false
                if (conversations != null) chosenFilter = MessageFilter.TEXTS
                graph.notificationOpens.consume(target)
            }
            else -> Unit
        }
    }

    // On the list itself Back is the tab shell's; only an open message is closed here.
    BackHandler(enabled = openId != null) { openId = null }

    val id = openId
    if (id == null && searching) {
        // Search across the calls, reached from the field at the top; it is no tab of its own and keeps nothing.
        SearchRoute(graph = graph, onClose = { searching = false }, onCallBack = onCallBack, onSeen = loader::markSeen)
    } else if (id == null && conversations != null) {
        val state by loader.state.collectAsStateWithLifecycle()
        val texts by conversations.state.collectAsStateWithLifecycle()
        InboxScreen(
            messages = state,
            conversations = texts,
            filter = filter,
            onFilterChange = { chosenFilter = it },
            listState = listState,
            chrome = chrome,
            onRefresh = {
                loader.refresh()
                conversations.refresh()
            },
            onLoadMore = {
                if (filter != MessageFilter.TEXTS) loader.loadMore()
                if (filter == MessageFilter.TEXTS || filter == MessageFilter.ALL) conversations.loadMore()
            },
            onOpenMessage = { openId = it.id },
            onOpenPerson = openPerson,
            onSearch = { searching = true },
            lineFilter = lineFilter,
        )
    } else if (id == null) {
        val state by loader.state.collectAsStateWithLifecycle()
        MessagesScreen(
            state = state,
            filter = filter,
            onFilterChange = { chosenFilter = it },
            listState = listState,
            chrome = chrome,
            onRefresh = loader::refresh,
            onLoadMore = loader::loadMore,
            onOpen = { openId = it.id },
            onSearch = { searching = true },
            onOpenPerson = openPerson,
            lineFilter = lineFilter,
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
    /** Opens the search screen; the field at the top of the list. Null hides the field. */
    onSearch: (() -> Unit)? = null,
    /** Opens a person's history from a row's avatar; null while the server has no person history. */
    onOpenPerson: ((String) -> Unit)? = null,
    /** The line id the list is narrowed to, or null for all lines (the top bar's filter). */
    lineFilter: String? = null,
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
            if (onSearch != null) SearchEntry(onClick = onSearch)
            FilterChipRow(
                options = MessageFilter.chips(texting = false),
                selected = filter,
                label = {
                    when (it) {
                        MessageFilter.ALL -> R.string.filter_all
                        MessageFilter.RECEPTIONIST -> R.string.filter_receptionist
                        MessageFilter.VOICEMAIL -> R.string.filter_voicemail
                        MessageFilter.TEXTS -> R.string.filter_texts
                    }
                },
                onChange = onFilterChange,
            )
        },
        show = { filter.matches(it) && LineFilter.matches(it, lineFilter) },
        filteredEmpty = when {
            lineFilter != null -> R.string.filter_empty_line_messages
            filter == MessageFilter.VOICEMAIL -> R.string.messages_filter_empty_voicemail
            else -> R.string.messages_filter_empty_receptionist
        },
        row = { call, _, _, locale -> MessageCard(call, zone, locale, onClick = { onOpen(call) }, onOpenPerson = onOpenPerson) },
    )
}

/**
 * One message as a card: avatar, who with the clock time at the right, a labeled type on its own line ("Receptionist" or "Voicemail") with its own
 * icon, two lines of preview, an unread dot, and the call button.
 */
@Composable
fun MessageCard(call: CallItem, zone: ZoneId, locale: Locale, onClick: () -> Unit, onOpenPerson: ((String) -> Unit)? = null) {
    val title = HistoryText.title(call, stringResource(R.string.unknown_caller))
    val time = HistoryText.timeOfDay(call.startedAt, zone, locale)
    val type = MessageText.typeOf(call)
    val typeLabel = stringResource(if (type == MessageType.VOICEMAIL) R.string.message_type_voicemail else R.string.message_type_receptionist)
    val preview = MessageText.preview(call)
    val noPreview = stringResource(if (type == MessageType.VOICEMAIL) R.string.voicemail_no_transcript else R.string.message_no_summary)
    val unread = !call.seen
    val unreadLabel = stringResource(R.string.message_unread)
    val lineDescription = shownLineDescription(call.line)
    val description = buildString {
        if (unread) append(unreadLabel).append(". ")
        append(title).append(". ").append(typeLabel)
        if (time != null) append(", ").append(time)
        if (lineDescription != null) append(". ").append(lineDescription)
        append(". ").append(preview ?: noPreview)
    }
    val from = call.from
    val historyLabel = stringResource(R.string.person_open_history, title)
    CardRow(
        // The avatar opens everything with this person; the rest of the card opens the message.
        leading = {
            if (onOpenPerson != null && from != null) {
                PersonAvatarButton(label = historyLabel, onClick = { onOpenPerson(from) }) { CallerAvatar(call) }
            } else {
                CallerAvatar(call)
            }
        },
        onClick = onClick,
        trailing = { CallIconButton(number = call.from, label = title, line = call.line) },
    ) {
        Column(
            modifier = Modifier.clearAndSetSemantics { contentDescription = description },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            // Who, with the unread dot and the time at the right edge of the same row. When a large font leaves the
            // name too little room beside them, the dot and time drop to a line of their own instead of cutting the name.
            NameAndTime(
                name = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            // A number used as the title never breaks inside itself.
                            if (call.name == null) title.replace(' ', '\u00A0') else title,
                            fontSize = 20.sp,
                            lineHeight = 26.sp,
                            fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        LineMark(call.line)
                    }
                },
                trailing = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (unread) {
                            Box(modifier = Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
                        }
                        if (time != null) {
                            Text(
                                time.replace(' ', '\u00A0'),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                },
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(
                    if (type == MessageType.VOICEMAIL) Icons.Outlined.Voicemail else Icons.Outlined.SupportAgent,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    typeLabel,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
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

/**
 * [name] on the left and [trailing] (the unread dot and the time) at the right edge of the same row. When the name's
 * natural width plus the trailing part does not fit, the trailing part moves to its own line, right-aligned, and the
 * name keeps the full width, so a large font never wraps the time or cuts the name beside the dot.
 */
@Composable
internal fun NameAndTime(name: @Composable () -> Unit, trailing: @Composable () -> Unit) {
    val gap = with(androidx.compose.ui.platform.LocalDensity.current) { 8.dp.roundToPx() }
    androidx.compose.ui.layout.Layout(content = {
        Box { name() }
        Box { trailing() }
    }) { measurables, constraints ->
        val nameM = measurables[0]
        val trailM = measurables[1]
        val trail = trailM.measure(constraints.copy(minWidth = 0, minHeight = 0))
        val natural = nameM.maxIntrinsicWidth(androidx.compose.ui.unit.Constraints.Infinity)
        val sideBySide = natural + gap + trail.width <= constraints.maxWidth
        val nameWidth = if (sideBySide) natural else constraints.maxWidth
        val nameP = nameM.measure(constraints.copy(minWidth = 0, minHeight = 0, maxWidth = nameWidth))
        if (sideBySide) {
            val height = maxOf(nameP.height, trail.height)
            layout(constraints.maxWidth, height) {
                nameP.placeRelative(0, (height - nameP.height) / 2)
                trail.placeRelative(constraints.maxWidth - trail.width, (height - trail.height) / 2)
            }
        } else {
            layout(constraints.maxWidth, nameP.height + trail.height) {
                nameP.placeRelative(0, 0)
                trail.placeRelative(constraints.maxWidth - trail.width, nameP.height)
            }
        }
    }
}
