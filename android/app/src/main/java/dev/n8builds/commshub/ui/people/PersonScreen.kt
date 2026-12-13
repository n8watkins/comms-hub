package dev.n8builds.commshub.ui.people

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.CallMade
import androidx.compose.material.icons.automirrored.outlined.CallMissed
import androidx.compose.material.icons.automirrored.outlined.CallReceived
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.HistoryCall
import dev.n8builds.commshub.data.HistoryItem
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.components.AvatarDisc
import dev.n8builds.commshub.ui.history.ActionPillHeight
import dev.n8builds.commshub.ui.history.ActionPillPadding
import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.texts.OutgoingText
import dev.n8builds.commshub.ui.texts.SendLabel
import dev.n8builds.commshub.ui.texts.TextBubble
import dev.n8builds.commshub.ui.texts.TextRules
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * One person's history as one thread, oldest at the top and newest at the bottom like a chat, grouped by day: each
 * call as a compact card (what happened, when, how long, the receptionist's one line; a tap opens the call), and while
 * texting is on each text as a bubble. Older items load as the owner scrolls up, keeping his place.
 *
 * [actions] are the Block and Save contact pills under the name; [bottomBar] holds Call and, while texting is on, the
 * message box. Stateless, so the screenshot tests can draw it.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PersonScreen(
    number: String,
    state: PersonState,
    outgoing: List<OutgoingText>,
    texting: Boolean,
    onBack: () -> Unit,
    onOpenCall: (String) -> Unit,
    onLoadOlder: () -> Unit,
    onRetry: () -> Unit,
    onRefresh: () -> Unit,
    onRetrySend: (OutgoingText) -> Unit,
    onSendAgain: (TextMessage) -> Unit,
    actions: @Composable () -> Unit,
    bottomBar: @Composable () -> Unit,
    listState: LazyListState = rememberLazyListState(),
    now: Instant = remember { Instant.now() },
) {
    val person = state.person
    val title = person?.name ?: PhoneNumbers.formatForDisplay(number)
    val subtitle = listOfNotNull(
        PhoneNumbers.formatForDisplay(number).takeIf { person?.name != null },
        person?.contact?.organization,
    ).joinToString(" · ").ifEmpty { null }
    Scaffold(
        topBar = {
            Column {
                TopAppBar(
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                        }
                    },
                    title = {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            PersonAvatar(person?.name)
                            Column {
                                Text(
                                    title.let { if (person?.name == null) it.replace(' ', ' ') else it },
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.semantics { heading() },
                                )
                                if (subtitle != null) {
                                    Text(
                                        subtitle,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    },
                )
                FlowRow(
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) { actions() }
            }
        },
        bottomBar = {
            Box(modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))) { bottomBar() }
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when {
                person == null && state.error != null -> Centered {
                    Text(problemText(state.error), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
                    TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
                }
                person == null -> Centered {
                    CircularProgressIndicator()
                    Text(stringResource(R.string.person_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                else -> Thread(state, outgoing, texting, title, listState, now, onOpenCall, onLoadOlder, onRefresh, onRetrySend, onSendAgain)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Thread(
    state: PersonState,
    outgoing: List<OutgoingText>,
    texting: Boolean,
    who: String,
    listState: LazyListState,
    now: Instant,
    onOpenCall: (String) -> Unit,
    onLoadOlder: () -> Unit,
    onRefresh: () -> Unit,
    onRetrySend: (OutgoingText) -> Unit,
    onSendAgain: (TextMessage) -> Unit,
) {
    val zone = remember { ZoneId.systemDefault() }
    val locale = LocalConfiguration.current.locales[0]
    // While texting is off no text is ever drawn, even one a stale answer still carried.
    val shown = if (texting) state else state.copy(items = state.items.filterIsInstance<HistoryItem.Call>())
    val local = if (texting) outgoing else emptyList()
    val entries = remember(shown, local, now, zone) { PersonFeed.entries(shown, local, now, zone) }
    // Which text of the owner's carries the plain "Delivered" line: the newest one only.
    val newestMine = entries.firstNotNullOfOrNull { entry ->
        when (entry) {
            is FeedEntry.Outgoing -> entry.key
            is FeedEntry.Item -> entry.key.takeIf { (entry.item as? HistoryItem.Text)?.text?.direction == TextDirection.OUTGOING }
            else -> null
        }
    }

    val nearTop by remember(listState) {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
            info.totalItemsCount > 0 && last >= info.totalItemsCount - LOAD_AHEAD
        }
    }
    LaunchedEffect(nearTop, state.nextCursor, state.load) {
        if (nearTop && PersonFeed.canLoadOlder(state) && !state.olderFailed) onLoadOlder()
    }

    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(state.load) { if (state.load == FeedLoad.IDLE) pulled = false }
    PullToRefreshBox(
        isRefreshing = pulled && state.load == FeedLoad.REFRESHING,
        onRefresh = {
            pulled = true
            onRefresh()
        },
        modifier = Modifier.fillMaxSize(),
    ) {
        if (entries.isEmpty()) {
            Centered {
                Text(stringResource(R.string.person_empty_title), style = MaterialTheme.typography.titleMedium)
                Text(
                    stringResource(if (texting) R.string.person_empty_texting else R.string.person_empty_calls),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
            return@PullToRefreshBox
        }
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val maxBubble = (maxWidth - 32.dp) * 0.82f
            LazyColumn(
                state = listState,
                reverseLayout = true,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = 8.dp, bottom = 12.dp),
            ) {
                items(entries, key = { it.key }) { entry ->
                    when (entry) {
                        is FeedEntry.Day -> DayHeading(entry, now, zone, locale)
                        is FeedEntry.Item -> when (val item = entry.item) {
                            is HistoryItem.Call -> CallEntry(item, zone, locale, onClick = { onOpenCall(item.call.id) })
                            is HistoryItem.Text -> {
                                val text = item.text
                                val label = TextRules.label(text)
                                TextBubble(
                                    // The server's stand-in words for pictures without words; the pictures line says it already.
                                    words = if (text.media != null && text.text == PICTURE_MESSAGE) "" else text.text,
                                    outgoing = text.direction == TextDirection.OUTGOING,
                                    who = who,
                                    time = HistoryText.timeOfDay(item.at, zone, locale),
                                    label = label,
                                    showLabel = label != null && (entry.key == newestMine || TextRules.alwaysShown(label)),
                                    detail = null,
                                    pictures = text.media?.count ?: 0,
                                    maxWidth = maxBubble,
                                    onTap = if (label == SendLabel.NOT_DELIVERED) ({ onSendAgain(text) }) else null,
                                )
                            }
                        }
                        is FeedEntry.Outgoing -> {
                            val pending = entry.text
                            val label = TextRules.label(pending)
                            TextBubble(
                                words = pending.sent?.text ?: pending.words,
                                outgoing = true,
                                who = who,
                                time = HistoryText.timeOfDay(pending.sent?.at ?: pending.at, zone, locale),
                                label = label,
                                showLabel = entry.key == newestMine || TextRules.alwaysShown(label),
                                detail = TextRules.failureDetail(pending.failure),
                                pictures = 0,
                                maxWidth = maxBubble,
                                onTap = when (label) {
                                    SendLabel.NOT_SENT -> ({ onRetrySend(pending) })
                                    SendLabel.NOT_DELIVERED -> pending.sent?.let { sent -> { onSendAgain(sent) } }
                                    else -> null
                                },
                            )
                        }
                    }
                }
                item(key = "top") { TopOfThread(state, who, onLoadOlder) }
            }
        }
    }
}

/** Above the oldest loaded item: a spinner while older items load, a retry when they failed, or the start of the history. */
@Composable
private fun TopOfThread(state: PersonState, who: String, onLoadOlder: () -> Unit) {
    Box(modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 24.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
        when {
            state.load == FeedLoad.OLDER -> CircularProgressIndicator(modifier = Modifier.size(24.dp))
            state.olderFailed -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.person_older_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = onLoadOlder, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
            }
            state.nextCursor == null -> Text(
                stringResource(R.string.person_start, who),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun DayHeading(day: FeedEntry.Day, now: Instant, zone: ZoneId, locale: Locale) {
    val text = when (day.kind) {
        DayKind.TODAY -> stringResource(R.string.history_today)
        DayKind.YESTERDAY -> stringResource(R.string.history_yesterday)
        else -> HistoryText.dateHeading(day.date, now, zone, locale)
    }
    Box(modifier = Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Text(
            text,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.semantics { heading() },
        )
    }
}

/** How a call entry looks: its icon, the icon's colors, and its words. */
private data class CallLook(val icon: ImageVector, val container: Color, val content: Color, val label: Int)

@Composable
private fun callLook(call: HistoryCall): CallLook {
    val s = MaterialTheme.colorScheme
    return when (call.kind) {
        CallKind.MISSED -> CallLook(Icons.AutoMirrored.Outlined.CallMissed, s.errorContainer, s.onErrorContainer, R.string.person_kind_missed)
        CallKind.ASSISTANT -> CallLook(Icons.Outlined.SupportAgent, s.primaryContainer, s.onPrimaryContainer, R.string.person_kind_receptionist)
        CallKind.VOICEMAIL -> CallLook(Icons.Outlined.Voicemail, s.tertiaryContainer, s.onTertiaryContainer, R.string.person_kind_voicemail)
        CallKind.OUTGOING -> CallLook(Icons.AutoMirrored.Outlined.CallMade, s.surfaceContainerHighest, s.onSurfaceVariant, R.string.person_kind_outgoing)
        CallKind.HUMAN -> CallLook(Icons.AutoMirrored.Outlined.CallReceived, s.surfaceContainerHighest, s.onSurfaceVariant, R.string.person_kind_answered)
        CallKind.BLOCKED -> CallLook(Icons.Outlined.Block, s.surfaceContainerHighest, s.onSurfaceVariant, R.string.person_kind_blocked)
        CallKind.OTHER -> CallLook(Icons.AutoMirrored.Outlined.CallReceived, s.surfaceContainerHighest, s.onSurfaceVariant, R.string.person_kind_other)
    }
}

/**
 * A call in the thread: a full-width outlined card, not a bubble, so calls and texts never look alike. The kind's
 * icon in its color, what happened with the time and length, and the receptionist's one line when there is one.
 */
@Composable
private fun CallEntry(item: HistoryItem.Call, zone: ZoneId, locale: Locale, onClick: () -> Unit) {
    val call = item.call
    val look = callLook(call)
    val kind = stringResource(look.label)
    val time = HistoryText.timeOfDay(item.at, zone, locale)
    val length = HistoryText.duration(call.durationSecs)
    val meta = listOfNotNull(time, length).joinToString(" · ")
    val openLabel = stringResource(R.string.person_open_call)
    val spoken = listOfNotNull(kind, meta.ifEmpty { null }, call.summary).joinToString(". ")
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp)
            .clearAndSetSemantics {
                contentDescription = spoken
                onClick(label = openLabel) { onClick(); true }
            },
    ) {
        Row(
            modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(shape = CircleShape, color = look.container, modifier = Modifier.size(36.dp)) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(look.icon, contentDescription = null, tint = look.content, modifier = Modifier.size(20.dp))
                }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    kind,
                    style = MaterialTheme.typography.titleSmall,
                    color = if (call.kind == CallKind.MISSED) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                )
                if (meta.isNotEmpty()) {
                    Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (call.summary != null) {
                    Text(
                        call.summary,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 6.dp).size(24.dp),
            )
        }
    }
}

/** The person's avatar in the top bar: the name's initial, else a person. */
@Composable
private fun PersonAvatar(name: String?) {
    val letter = name?.trim()?.firstOrNull()?.takeIf { it.isLetter() }?.uppercaseChar()?.toString()
    val s = MaterialTheme.colorScheme
    AvatarDisc(if (letter != null) s.primaryContainer else s.surfaceContainerHighest, modifier = Modifier.size(40.dp)) {
        if (letter != null) {
            Text(letter, style = MaterialTheme.typography.titleMedium, color = s.onPrimaryContainer)
        } else {
            Icon(Icons.Outlined.Person, contentDescription = null, tint = s.onSurfaceVariant, modifier = Modifier.size(22.dp))
        }
    }
}

/** The Call button of the bottom bar: a round button beside the message box, a full pill when there is no box. */
@Composable
fun PersonCallButton(number: String, label: String, wide: Boolean, onCall: (String) -> Unit) {
    val description = stringResource(R.string.person_call_label, label)
    if (wide) {
        FilledTonalButton(
            onClick = { onCall(number) },
            contentPadding = ActionPillPadding,
            modifier = Modifier.fillMaxWidth().heightIn(min = ActionPillHeight).semantics { contentDescription = description },
        ) {
            Icon(Icons.Filled.Call, contentDescription = null, modifier = Modifier.size(18.dp))
            Text(stringResource(R.string.person_call), modifier = Modifier.padding(start = 8.dp), maxLines = 1)
        }
    } else {
        FilledTonalIconButton(onClick = { onCall(number) }, modifier = Modifier.size(52.dp)) {
            Icon(Icons.Filled.Call, contentDescription = description)
        }
    }
}

@Composable
private fun Centered(content: @Composable () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) { content() }
}

private const val LOAD_AHEAD = 4
private const val PICTURE_MESSAGE = "Picture message"
