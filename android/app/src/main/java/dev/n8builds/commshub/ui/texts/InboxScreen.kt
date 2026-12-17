package dev.n8builds.commshub.ui.texts

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Person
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.Conversation
import dev.n8builds.commshub.data.LineFilter
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.components.AvatarIcon
import dev.n8builds.commshub.ui.components.AvatarLetter
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.components.SectionHeading
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.history.CallListReducer
import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.history.FilterChipRow
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.history.ListLoad
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.messages.MessageCard
import dev.n8builds.commshub.ui.messages.MessageFilter
import dev.n8builds.commshub.ui.messages.NameAndTime
import dev.n8builds.commshub.ui.search.SearchEntry
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.voicemail.VoicemailText
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The Messages tab while texting is on: the receptionist's messages and voicemails and the people the owner texts with,
 * as one list under day headings, newest first, with the chips All, Receptionist, Voicemail and Texts. A conversation
 * opens that person's history and texts; a message opens the call screen as before. Stateless, for the screenshot tests.
 */
@Composable
fun InboxScreen(
    messages: CallListState,
    conversations: ConversationsState,
    filter: MessageFilter,
    onFilterChange: (MessageFilter) -> Unit,
    listState: LazyListState,
    chrome: TabChrome,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpenMessage: (CallItem) -> Unit,
    onOpenPerson: ((String) -> Unit)?,
    onSearch: (() -> Unit)?,
    /** The line id the list is narrowed to, or null for all lines. A text conversation has no line, so none shows while a line is picked. */
    lineFilter: String? = null,
) {
    val narrowedMessages = remember(messages, lineFilter) {
        if (lineFilter == null) messages else messages.copy(items = messages.items.filter { LineFilter.matches(it, lineFilter) })
    }
    val narrowedConversations = remember(conversations, lineFilter) {
        if (lineFilter == null) conversations else conversations.copy(items = emptyList(), nextCursor = null)
    }
    InboxContent(
        messages = narrowedMessages,
        conversations = narrowedConversations,
        filter = filter,
        lineFiltered = lineFilter != null,
        onFilterChange = onFilterChange,
        listState = listState,
        chrome = chrome,
        onRefresh = onRefresh,
        onLoadMore = onLoadMore,
        onOpenMessage = onOpenMessage,
        onOpenPerson = onOpenPerson,
        onSearch = onSearch,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun InboxContent(
    messages: CallListState,
    conversations: ConversationsState,
    filter: MessageFilter,
    lineFiltered: Boolean,
    onFilterChange: (MessageFilter) -> Unit,
    listState: LazyListState,
    chrome: TabChrome,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpenMessage: (CallItem) -> Unit,
    onOpenPerson: ((String) -> Unit)?,
    onSearch: (() -> Unit)?,
) {
    val rows = remember(messages.items, messages.nextCursor, conversations.items, conversations.nextCursor, filter) {
        InboxMerge.rows(messages.items, messages.nextCursor != null, conversations.items, conversations.nextCursor != null, filter)
    }
    val usesCalls = filter != MessageFilter.TEXTS
    val usesTexts = filter == MessageFilter.TEXTS || filter == MessageFilter.ALL
    val loading = (usesCalls && !messages.loadedOnce && messages.items.isEmpty()) || (usesTexts && !conversations.loadedOnce)
    val error = (if (usesCalls) messages.error?.takeIf { !messages.moreFailed } else null)
        ?: (if (usesTexts) conversations.error?.takeIf { !conversations.moreFailed } else null)
    val loadingMore = (usesCalls && messages.load == ListLoad.MORE) || (usesTexts && conversations.load == ListLoad.MORE)
    val moreFailed = (usesCalls && messages.moreFailed) || (usesTexts && conversations.moreFailed)
    val hasMore = (usesCalls && CallListReducer.canLoadMore(messages)) || (usesTexts && ConversationsReducer.canLoadMore(conversations))
    val busy = messages.load == ListLoad.REFRESHING || conversations.load == ListLoad.REFRESHING

    Scaffold(topBar = chrome.topBar, bottomBar = chrome.bottomBar, snackbarHost = chrome.snackbarHost, containerColor = MaterialTheme.colorScheme.surface) { padding ->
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
            val now = remember { Instant.now() }
            val zone = remember { ZoneId.systemDefault() }
            val locale = LocalConfiguration.current.locales[0]
            val today = stringResource(R.string.history_today)
            val yesterday = stringResource(R.string.history_yesterday)

            val nearEnd by remember(listState) {
                derivedStateOf {
                    val info = listState.layoutInfo
                    val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
                    info.totalItemsCount > 0 && last >= info.totalItemsCount - 5
                }
            }
            LaunchedEffect(nearEnd, hasMore, rows.size) { if (nearEnd && hasMore && !loadingMore && !moreFailed) onLoadMore() }

            LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 8.dp)) {
                item(key = "header") {
                    Column {
                        if (onSearch != null) SearchEntry(onClick = onSearch)
                        FilterChipRow(
                            options = MessageFilter.chips(texting = true),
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
                    }
                }
                when {
                    rows.isEmpty() && loading -> item(key = "loading") {
                        Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator()
                            Text(stringResource(R.string.history_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    rows.isEmpty() && error != null -> item(key = "failed") {
                        Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(problemText(error), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                            TextButton(onClick = onRefresh, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
                        }
                    }
                    rows.isEmpty() -> item(key = "empty") {
                        Text(
                            stringResource(
                                if (lineFiltered) R.string.filter_empty_line_messages else when (filter) {
                                    MessageFilter.TEXTS -> R.string.texts_filter_empty
                                    MessageFilter.VOICEMAIL -> R.string.messages_filter_empty_voicemail
                                    MessageFilter.RECEPTIONIST -> R.string.messages_filter_empty_receptionist
                                    MessageFilter.ALL -> R.string.messages_empty_title
                                },
                            ),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth().padding(32.dp),
                        )
                    }
                }
                val entries = withHeadings(rows, now, zone, locale, today, yesterday)
                items(entries, key = { it.first }) { (_, entry) ->
                    when (entry) {
                        is String -> SectionHeading(entry)
                        is InboxRow.Message -> MessageCard(entry.call, zone, locale, onClick = { onOpenMessage(entry.call) }, onOpenPerson = onOpenPerson)
                        is InboxRow.Texts -> ConversationCard(entry.conversation, zone, locale, onOpen = { onOpenPerson?.invoke(entry.conversation.number) })
                    }
                }
                item(key = "footer") {
                    Box(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), contentAlignment = Alignment.Center) {
                        when {
                            loadingMore -> CircularProgressIndicator(modifier = Modifier.size(24.dp))
                            moreFailed -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(stringResource(R.string.history_more_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                TextButton(onClick = onLoadMore, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
                            }
                            hasMore -> TextButton(onClick = onLoadMore, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_load_more)) }
                        }
                    }
                }
            }
        }
    }
}

/** The rows with a day heading before each new day, keyed for the list: a heading is a String, a row an [InboxRow]. */
private fun withHeadings(rows: List<InboxRow>, now: Instant, zone: ZoneId, locale: Locale, today: String, yesterday: String): List<Pair<String, Any>> {
    val out = ArrayList<Pair<String, Any>>(rows.size + 8)
    var lastDate: java.time.LocalDate? = null
    for (row in rows) {
        val day = HistoryText.dayOf(row.at, now, zone)
        if (day != null && day.date != lastDate) {
            val text = when (day.kind) {
                DayKind.TODAY -> today
                DayKind.YESTERDAY -> yesterday
                else -> HistoryText.dateHeading(day.date, now, zone, locale)
            }
            out += "day-${day.date}" to text
            lastDate = day.date
        }
        out += row.key to row
    }
    return out
}

/**
 * One person's texts as a card, in the Messages list style: the avatar, who with the unread dot and the time, a labeled
 * "Text" line with its icon (or "Texted STOP"), two lines of the newest text ("You: " for the owner's), the call button.
 */
@Composable
fun ConversationCard(conversation: Conversation, zone: ZoneId, locale: Locale, onOpen: () -> Unit) {
    val title = conversation.name ?: PhoneNumbers.formatForDisplay(conversation.number)
    val last = conversation.lastMessage
    val time = last?.let { HistoryText.timeOfDay(it.at, zone, locale) }
    val words = VoicemailText.preview(last?.text, PREVIEW_CHARS)
    val preview = when {
        words == null -> null
        last?.direction == TextDirection.OUTGOING -> stringResource(R.string.conversation_you, words)
        else -> words
    }
    val unread = conversation.unread > 0
    val typeLabel = stringResource(if (conversation.optedOut) R.string.conversation_opted_out else R.string.message_type_text)
    val description = buildString {
        if (unread) append(stringResource(R.string.conversation_unread, conversation.unread)).append(". ")
        append(title).append(". ").append(typeLabel)
        if (time != null) append(", ").append(time)
        if (preview != null) append(". ").append(preview)
    }
    val letter = conversation.name?.trim()?.firstOrNull()?.takeIf { it.isLetter() }?.uppercaseChar()?.toString()
    CardRow(
        leading = { if (letter != null) AvatarLetter(letter) else AvatarIcon(Icons.Outlined.Person) },
        onClick = onOpen,
        trailing = { CallIconButton(number = conversation.number.takeIf { it.startsWith("+") }, label = title) },
    ) {
        Column(modifier = Modifier.clearAndSetSemantics { contentDescription = description }, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            // The Messages row's layout: the dot and time beside the name, or on a line of their own when the name needs it.
            NameAndTime(
                name = {
                    Text(
                        // A number used as the title never breaks inside itself.
                        if (conversation.name == null) title.replace(' ', ' ') else title,
                        fontSize = 20.sp,
                        lineHeight = 26.sp,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                trailing = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (unread) Box(modifier = Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
                        if (time != null) {
                            Text(
                                time.replace(' ', ' '),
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
                    Icons.AutoMirrored.Outlined.Chat,
                    contentDescription = null,
                    tint = if (conversation.optedOut) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(18.dp),
                )
                Text(typeLabel, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (preview != null) {
                Text(
                    preview,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** A round avatar that opens the person's history; the card's own tap still opens the row. */
@Composable
fun PersonAvatarButton(label: String, onClick: () -> Unit, avatar: @Composable () -> Unit) {
    Box(
        modifier = Modifier
            .size(48.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClickLabel = label, onClick = onClick),
    ) { avatar() }
}

private const val PREVIEW_CHARS = 160
