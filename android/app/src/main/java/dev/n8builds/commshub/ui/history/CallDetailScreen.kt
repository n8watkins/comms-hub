package dev.n8builds.commshub.ui.history

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.PhoneMissed
import androidx.compose.material.icons.outlined.PhoneInTalk
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.data.TranscriptLine
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.components.LineBadge
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.ui.dialer.LocalStartCallOnLine
import dev.n8builds.commshub.ui.meetings.MeetingText
import java.time.ZoneId

/** The detail screen's own state while the call is fetched. */
sealed interface DetailState {
    data object Loading : DetailState
    data class Loaded(val call: CallDetail) : DetailState
    data class Failed(val error: HubError) : DetailState
}

/**
 * One call: who, when and how it ended, the receptionist's summary, and the conversation as a message thread (the
 * caller on the left, the receptionist on the right). A voicemail shows its player first and its words as one
 * bubble from the caller; any other recording is pinned at the bottom, so it is never buried under the thread.
 * All caller and model text is shown as plain, selectable text.
 *
 * [extra] sits beside the call-back button (the block and save-contact pills) and [note] under them (its error); both are empty by default.
 * [previewPlayer] draws the player from a fixed state instead of [player]; the screenshot tests use it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CallDetailScreen(
    state: DetailState,
    player: CallAudioPlayer?,
    playbackBlockedByCall: Boolean,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onCallBack: ((String) -> Unit)?,
    extra: @Composable () -> Unit = {},
    note: @Composable () -> Unit = {},
    previewPlayer: PlayerState? = null,
    /** Where short messages ("could not mark this as read") appear; null shows none. */
    snackbarHostState: SnackbarHostState? = null,
    /** The summary card's starting state; the screenshot tests draw it open. */
    summaryExpanded: Boolean = false,
    /** Opens everything with the caller (the person history) from the name; null hides the way in. */
    onOpenPerson: ((String) -> Unit)? = null,
) {
    val loaded = (state as? DetailState.Loaded)?.call
    // A voicemail's player sits at the top of the screen; the other recordings are pinned at the bottom.
    val pinnedAudio = loaded != null && loaded.item.audio != AudioStatus.NONE && loaded.item.kind != CallKind.VOICEMAIL
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.detail_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        bottomBar = {
            if (loaded != null && pinnedAudio) {
                Surface(color = MaterialTheme.colorScheme.surfaceContainer, modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.navigationBarsPadding().padding(vertical = 4.dp)) {
                        AudioSection(loaded, player, playbackBlockedByCall, onRetry, previewPlayer)
                    }
                }
            }
        },
        snackbarHost = { snackbarHostState?.let { SnackbarHost(it) } },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        when (state) {
            DetailState.Loading -> Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator()
                    Text(
                        stringResource(R.string.detail_loading),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            is DetailState.Failed -> Box(Modifier.fillMaxSize().padding(padding).padding(32.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(problemText(state.error), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.history_retry))
                    }
                }
            }
            is DetailState.Loaded -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 24.dp),
            ) {
                DetailBody(state.call, player, playbackBlockedByCall, onRetry, onCallBack, extra, note, previewPlayer, pinnedAudio, summaryExpanded, onOpenPerson)
            }
        }
    }
}

@Composable
private fun DetailBody(
    call: CallDetail,
    player: CallAudioPlayer?,
    playbackBlockedByCall: Boolean,
    onRecheck: () -> Unit,
    onCallBack: ((String) -> Unit)?,
    extra: @Composable () -> Unit,
    note: @Composable () -> Unit,
    previewPlayer: PlayerState?,
    pinnedAudio: Boolean,
    summaryExpanded: Boolean,
    onOpenPerson: ((String) -> Unit)?,
) {
    val item = call.item
    val locale = LocalConfiguration.current.locales[0]
    val title = HistoryText.title(item, stringResource(R.string.unknown_caller))
    val whenText = remember(item.startedAt, locale) { HistoryText.fullWhen(item.startedAt, ZoneId.systemDefault(), locale) }
    val length = HistoryText.duration(item.durationSecs)
    val outcome = outcomeLabel(HistoryText.outcome(item.kind))
    val startCallOnLine = LocalStartCallOnLine.current

    Column(modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val from = item.from
        if (onOpenPerson != null && from != null) {
            // The name leads to everything with this person: earlier calls and, while texting is on, the texts.
            val label = stringResource(R.string.person_open_history, title)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button, onClickLabel = label) { onOpenPerson(from) }
                    .heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(title, style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurface)
                    HistoryText.numberLine(item)?.let {
                        Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 8.dp)) {
                    Text(stringResource(R.string.person_history_short), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                    Icon(
                        Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
        } else {
            Text(title, style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurface)
            HistoryText.numberLine(item)?.let {
                Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        // Two short lines, so neither breaks mid-phrase: how it ended, then when and how long.
        Text(
            outcome,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 4.dp),
        )
        val whenAndLength = listOfNotNull(
            whenText?.replace(' ', '\u00A0'),
            length?.let { stringResource(R.string.detail_length, it).replace(' ', '\u00A0') },
        ).joinToString(" \u00B7 ")
        if (whenAndLength.isNotEmpty()) {
            Text(whenAndLength, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // Which of the account's lines this call came in on; only drawn while the account has two or more.
        LineBadge(item.line, modifier = Modifier.padding(top = 2.dp))
        if (item.isSpam) {
            Text(stringResource(R.string.history_spam), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.error)
        }
        // "Booked: <when>" when this call produced a meeting; a hold still waiting for the owner says so.
        call.booking?.let { booking ->
            val bookedWhen = MeetingText.fullWhen(booking.startsAt, ZoneId.systemDefault(), locale)
            val line = when {
                bookedWhen == null -> null
                booking.status == MeetingStatus.CONFIRMED -> stringResource(R.string.detail_booked, bookedWhen)
                booking.status == MeetingStatus.PENDING -> stringResource(R.string.detail_booked_hold, bookedWhen)
                else -> null
            }
            if (line != null) {
                Row(
                    modifier = Modifier.padding(top = 4.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        Icons.Outlined.Event,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(top = 2.dp).size(20.dp),
                    )
                    Text(line, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }

    // Call back (the main action), Block and Save contact: pills of one height, wrapping when the font is large.
    @OptIn(ExperimentalLayoutApi::class)
    FlowRow(
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (onCallBack != null && item.from != null) {
            FilledTonalButton(
                // Calls back on the line this call came in on (the "From" pick when the call has no line).
                onClick = { if (item.line != null) startCallOnLine(item.from, item.line.id) else onCallBack(item.from) },
                contentPadding = ActionPillPadding,
                modifier = Modifier.heightIn(min = ActionPillHeight),
            ) {
                Icon(Icons.Filled.Call, contentDescription = null, modifier = Modifier.size(18.dp))
                Text(stringResource(R.string.detail_call_back), modifier = Modifier.padding(start = 8.dp), maxLines = 1)
            }
        }
        extra()
    }
    Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) { note() }

    // A missed or blocked call with nothing recorded says so plainly instead of leaving the screen bare.
    val bare = call.summary == null && call.nextStep == null && call.facts.isEmpty() && call.transcript.isEmpty() &&
        call.voicemailTranscript == null && item.audio == AudioStatus.NONE
    if (bare && (item.kind == CallKind.MISSED || item.kind == CallKind.BLOCKED)) {
        NothingRecordedCard(item.kind == CallKind.BLOCKED)
    }

    // A voicemail: the player first, directly under the header.
    if (item.kind == CallKind.VOICEMAIL && item.audio != AudioStatus.NONE) {
        Header(stringResource(R.string.detail_voicemail))
        AudioSection(call, player, playbackBlockedByCall, onRecheck, previewPlayer)
    }

    if (call.summary != null || call.nextStep != null || call.facts.isNotEmpty()) {
        SummaryCard(call, summaryExpanded)
    }

    val hasThread = call.transcript.isNotEmpty() || item.kind == CallKind.VOICEMAIL
    if (hasThread) {
        Header(stringResource(if (item.kind == CallKind.VOICEMAIL) R.string.thread_voicemail_heading else R.string.detail_transcript))
        val lines = when {
            call.transcript.isNotEmpty() -> call.transcript
            call.voicemailTranscript != null -> listOf(TranscriptLine(TranscriptLine.Speaker.CALLER, call.voicemailTranscript))
            else -> emptyList()
        }
        if (lines.isEmpty()) {
            Text(
                stringResource(R.string.thread_voicemail_no_words),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        } else {
            Thread(lines)
        }
    } else if (item.kind == CallKind.ASSISTANT) {
        Header(stringResource(R.string.detail_transcript))
        Text(
            stringResource(R.string.thread_no_words),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
        )
    }

    // Recordings other than a voicemail are pinned at the bottom (see CallDetailScreen); a pending save still says so there.
    if (!pinnedAudio && item.kind != CallKind.VOICEMAIL && item.audio != AudioStatus.NONE) {
        AudioSection(call, player, playbackBlockedByCall, onRecheck, previewPlayer)
    }
}

/** Every action pill on the call screen shares this height and inner padding (Call back, Block, Save contact). */
val ActionPillHeight = 48.dp
val ActionPillPadding = PaddingValues(start = 14.dp, end = 16.dp)

@Composable
private fun NothingRecordedCard(blocked: Boolean) {
    Card(
        shape = ListCardShape,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(
                if (blocked) Icons.Outlined.Block else Icons.Outlined.PhoneMissed,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 1.dp).size(20.dp),
            )
            Text(
                stringResource(if (blocked) R.string.detail_nothing_blocked else R.string.detail_nothing_missed),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }
}

/**
 * The receptionist's summary as a compact card above the thread: at most three lines, so the conversation starts on the
 * first screen. "More" opens the whole summary with the next step and the details; "Less" folds them again.
 */
@Composable
private fun SummaryCard(call: CallDetail, startExpanded: Boolean = false) {
    var expanded by rememberSaveable { mutableStateOf(startExpanded) }
    var overflows by remember { mutableStateOf(false) }
    val lead = call.summary ?: call.nextStep
    val hasMore = overflows || (call.summary != null && call.nextStep != null) || call.facts.isNotEmpty()
    val toggleLabel = stringResource(if (expanded) R.string.detail_less else R.string.detail_more)
    Card(
        shape = ListCardShape,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        val content: @Composable () -> Unit = {
            Column(
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (expanded) {
                    call.summary?.let { Labeled(stringResource(R.string.detail_summary), it) }
                    call.nextStep?.let { Labeled(stringResource(R.string.detail_next_step), it) }
                    if (call.facts.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                stringResource(R.string.detail_details),
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            call.facts.forEach { fact ->
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                                    Text(fact.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(0.4f))
                                    Text(fact.value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(0.6f))
                                }
                            }
                        }
                    }
                } else if (lead != null) {
                    Text(
                        lead,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = SUMMARY_COLLAPSED_LINES,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { overflows = it.hasVisualOverflow },
                    )
                }
                if (hasMore) {
                    Text(
                        toggleLabel,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
        }
        if (hasMore) {
            // The whole card is the target, so "More" is easy to hit without a tall button taking room from the thread.
            Column(modifier = Modifier.clickable(role = Role.Button, onClickLabel = toggleLabel) { expanded = !expanded }) {
                if (expanded) SelectionContainer { content() } else content()
            }
        } else {
            SelectionContainer { content() }
        }
    }
}

private const val SUMMARY_COLLAPSED_LINES = 3

@Composable
private fun Labeled(label: String, text: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
    }
}

/**
 * The conversation as chat bubbles in the order it was said: the caller (and anyone else) on the left, the
 * receptionist on the right. Each side is named once, above its first bubble; the text can be selected and copied.
 */
@Composable
internal fun Thread(lines: List<TranscriptLine>) {
    val callerLabel = stringResource(R.string.detail_speaker_caller)
    val receptionistLabel = stringResource(R.string.detail_speaker_receptionist)
    val otherLabel = stringResource(R.string.detail_speaker_other)
    BoxWithConstraints(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        val maxBubble = maxWidth * 0.82f
        SelectionContainer {
            Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                val named = HashSet<TranscriptLine.Speaker>()
                lines.forEach { line ->
                    val mine = line.speaker == TranscriptLine.Speaker.RECEPTIONIST
                    val label = when (line.speaker) {
                        TranscriptLine.Speaker.RECEPTIONIST -> receptionistLabel
                        TranscriptLine.Speaker.CALLER -> callerLabel
                        TranscriptLine.Speaker.OTHER -> otherLabel
                    }
                    // The first bubble of a side carries its name; the side's color and edge say the rest.
                    val showLabel = named.add(line.speaker)
                    Bubble(line.text, label, mine, showLabel, maxBubble)
                }
            }
        }
    }
}

@Composable
private fun Bubble(text: String, speaker: String, mine: Boolean, showLabel: Boolean, maxWidth: androidx.compose.ui.unit.Dp) {
    val colors = MaterialTheme.colorScheme
    val shape = if (mine) {
        RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 4.dp)
    } else {
        RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 4.dp, bottomEnd = 18.dp)
    }
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
    ) {
        if (showLabel) {
            Text(
                speaker,
                style = MaterialTheme.typography.labelMedium,
                color = colors.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
            )
        }
        Surface(
            shape = shape,
            color = if (mine) colors.primaryContainer else colors.surfaceContainerHighest,
            contentColor = if (mine) colors.onPrimaryContainer else colors.onSurface,
            modifier = Modifier
                .widthIn(max = maxWidth)
                .clearAndSetSemantics { contentDescription = "$speaker: $text" },
        ) {
            Text(
                text,
                style = MaterialTheme.typography.bodyLarge,
                textAlign = TextAlign.Start,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            )
        }
    }
}

@Composable
private fun Header(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
    )
}

/** The recording: the player when it is ready, or a line saying it is still being saved. */
@Composable
private fun AudioSection(
    call: CallDetail,
    player: CallAudioPlayer?,
    blockedByCall: Boolean,
    onRecheck: () -> Unit,
    previewPlayer: PlayerState?,
) {
    when (call.item.audio) {
        AudioStatus.READY -> PlayerCard(player, blockedByCall, previewPlayer)
        AudioStatus.SAVING -> Row(
            modifier = Modifier.padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                stringResource(R.string.detail_audio_saving),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRecheck, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
        }
        AudioStatus.NONE -> Unit
    }
}

@Composable
private fun PlayerCard(player: CallAudioPlayer?, blockedByCall: Boolean, preview: PlayerState?) {
    Card(
        shape = ListCardShape,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
    ) {
        if (preview != null) {
            PlayerControls(preview, blockedByCall, onPlay = {}, onPause = {}, onSeekTo = {}, onToggleEarpiece = {})
            return@Card
        }
        if (player == null) {
            Text(
                stringResource(if (blockedByCall) R.string.detail_audio_call else R.string.detail_audio_failed),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(16.dp),
            )
            return@Card
        }
        val state by player.state.collectAsStateWithLifecycle()
        PlayerControls(state, blockedByCall, player::play, player::pause, player::seekTo, player::toggleEarpiece)
    }
}

@Composable
private fun PlayerControls(
    state: PlayerState,
    blockedByCall: Boolean,
    onPlay: () -> Unit,
    onPause: () -> Unit,
    onSeekTo: (Long) -> Unit,
    onToggleEarpiece: () -> Unit,
) {
    if (state.phase == PlaybackPhase.FAILED) {
        Text(
            stringResource(R.string.detail_audio_failed),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(16.dp),
        )
        return
    }
    var dragging by remember { mutableStateOf(false) }
    var dragFraction by remember { mutableFloatStateOf(0f) }
    val ready = state.phase != PlaybackPhase.PREPARING
    val seekLabel = stringResource(R.string.detail_seek)
    val fraction = if (dragging) dragFraction else PlaybackMath.fraction(state.positionMs, state.durationMs)
    val shownPosition = if (dragging) PlaybackMath.position(dragFraction, state.durationMs) else state.positionMs
    Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val playing = state.phase == PlaybackPhase.PLAYING
            FilledIconButton(
                onClick = { if (playing) onPause() else onPlay() },
                enabled = ready && !blockedByCall,
                modifier = Modifier.size(48.dp),
            ) {
                Icon(
                    if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                    contentDescription = stringResource(if (playing) R.string.detail_pause else R.string.detail_play),
                )
            }
            Slider(
                value = fraction,
                onValueChange = {
                    dragging = true
                    dragFraction = it
                },
                onValueChangeFinished = {
                    onSeekTo(PlaybackMath.position(dragFraction, state.durationMs))
                    dragging = false
                },
                enabled = ready,
                modifier = Modifier
                    .weight(1f)
                    .semantics { contentDescription = seekLabel },
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                "${HistoryText.clock(shownPosition)} / ${HistoryText.clock(state.durationMs)}",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Clip,
            )
            if (state.earpieceAvailable) {
                val action = stringResource(if (state.earpiece) R.string.detail_route_to_speaker else R.string.detail_route_to_earpiece)
                TextButton(
                    onClick = onToggleEarpiece,
                    modifier = Modifier
                        .heightIn(min = 48.dp)
                        .semantics { contentDescription = action },
                ) {
                    Icon(
                        if (state.earpiece) Icons.Outlined.PhoneInTalk else Icons.AutoMirrored.Outlined.VolumeUp,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        stringResource(if (state.earpiece) R.string.detail_route_earpiece else R.string.detail_route_speaker),
                        modifier = Modifier.padding(start = 8.dp),
                    )
                }
            }
        }
    }
}
