package dev.n8builds.commshub.ui.history

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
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
import androidx.compose.material3.Slider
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.TranscriptLine
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.ui.meetings.MeetingText
import java.time.ZoneId

/** The detail screen's own state while the call is fetched. */
sealed interface DetailState {
    data object Loading : DetailState
    data class Loaded(val call: CallDetail) : DetailState
    data class Failed(val error: HubError) : DetailState
}

/**
 * One call: who, when and how it ended, the recording to play, the receptionist's summary and the
 * words of the conversation. All caller and model text is shown as plain text.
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
    /** Extra controls under the call-back button (the block button); empty by default. */
    extra: @Composable () -> Unit = {},
    /** Opens the conversation at once (the screenshot tests use it); it starts folded. */
    transcriptExpanded: Boolean = false,
) {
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
                    .navigationBarsPadding()
                    .padding(bottom = 24.dp),
            ) {
                DetailBody(state.call, player, playbackBlockedByCall, onRetry, onCallBack, extra, transcriptExpanded)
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
    transcriptExpanded: Boolean,
) {
    val item = call.item
    val locale = LocalConfiguration.current.locales[0]
    val title = HistoryText.title(item, stringResource(R.string.unknown_caller))
    val whenText = remember(item.startedAt, locale) { HistoryText.fullWhen(item.startedAt, ZoneId.systemDefault(), locale) }
    val length = HistoryText.duration(item.durationSecs)
    val outcome = outcomeLabel(HistoryText.outcome(item.kind))

    Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurface)
        HistoryText.numberLine(item)?.let {
            Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(
            listOfNotNull(
                outcome,
                whenText,
                length?.let { stringResource(R.string.detail_length, it) },
            ).joinToString(" · "),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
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
                Text(line, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }

    if (onCallBack != null && item.from != null) {
        FilledTonalButton(
            onClick = { onCallBack(item.from) },
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).heightIn(min = 48.dp),
        ) {
            Icon(Icons.Filled.Call, contentDescription = null, modifier = Modifier.size(18.dp))
            Text(stringResource(R.string.detail_call_back), modifier = Modifier.padding(start = 8.dp))
        }
    }

    extra()

    // The receptionist's summary comes first, the conversation folded under it, then the recording and the
    // voicemail words. Text can be selected and copied; none of it is stored or logged.
    SelectionContainer {
        Column {
            call.summary?.let {
                Header(stringResource(R.string.detail_summary))
                Body(it)
            }
            call.nextStep?.let {
                Header(stringResource(R.string.detail_next_step))
                Body(it)
            }
            if (call.facts.isNotEmpty()) {
                Header(stringResource(R.string.detail_details))
                call.facts.forEach { fact ->
                    Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        Text(fact.label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(0.4f))
                        Text(fact.value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(0.6f))
                    }
                }
            }
        }
    }

    if (call.transcript.isNotEmpty()) {
        TranscriptSection(call.transcript, startExpanded = transcriptExpanded)
    }

    when (item.audio) {
        AudioStatus.READY -> {
            Header(stringResource(if (item.kind == CallKind.VOICEMAIL) R.string.detail_voicemail else R.string.detail_recording))
            PlayerCard(player, playbackBlockedByCall)
        }
        AudioStatus.SAVING -> {
            Header(stringResource(R.string.detail_recording))
            Row(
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
        }
        AudioStatus.NONE -> Unit
    }

    call.voicemailTranscript?.let {
        SelectionContainer {
            Column {
                Header(stringResource(R.string.detail_voicemail))
                Body(it)
            }
        }
    }
}

/** The conversation, folded away until the owner asks for it; the lines are selectable once open. */
@Composable
private fun TranscriptSection(lines: List<TranscriptLine>, startExpanded: Boolean) {
    var expanded by rememberSaveable { mutableStateOf(startExpanded) }
    Header(stringResource(R.string.detail_transcript))
    TextButton(
        onClick = { expanded = !expanded },
        modifier = Modifier.padding(horizontal = 16.dp).heightIn(min = 48.dp),
        contentPadding = PaddingValues(horizontal = 0.dp),
    ) {
        Text(
            if (expanded) stringResource(R.string.detail_transcript_hide) else stringResource(R.string.detail_transcript_show, lines.size),
        )
        Icon(
            if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
            contentDescription = null,
            modifier = Modifier.padding(start = 4.dp).size(20.dp),
        )
    }
    if (expanded) {
        SelectionContainer {
            Column {
                lines.forEach { line ->
                    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
                        Text(
                            stringResource(
                                when (line.speaker) {
                                    TranscriptLine.Speaker.RECEPTIONIST -> R.string.detail_speaker_receptionist
                                    TranscriptLine.Speaker.CALLER -> R.string.detail_speaker_caller
                                    TranscriptLine.Speaker.OTHER -> R.string.detail_speaker_other
                                },
                            ),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(line.text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                    }
                }
            }
        }
    }
}

@Composable
private fun Header(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
    )
}

@Composable
private fun Body(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
    )
}

@Composable
private fun PlayerCard(player: CallAudioPlayer?, blockedByCall: Boolean) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
    ) {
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
        if (state.phase == PlaybackPhase.FAILED) {
            Text(
                stringResource(R.string.detail_audio_failed),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(16.dp),
            )
            return@Card
        }
        var dragging by remember { mutableStateOf(false) }
        var dragFraction by remember { mutableFloatStateOf(0f) }
        val ready = state.phase != PlaybackPhase.PREPARING
        val seekLabel = stringResource(R.string.detail_seek)
        val fraction = if (dragging) dragFraction else PlaybackMath.fraction(state.positionMs, state.durationMs)
        val shownPosition = if (dragging) PlaybackMath.position(dragFraction, state.durationMs) else state.positionMs
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val playing = state.phase == PlaybackPhase.PLAYING
                FilledIconButton(
                    onClick = { if (playing) player.pause() else player.play() },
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
                        player.seekTo(PlaybackMath.position(dragFraction, state.durationMs))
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
                        onClick = player::toggleEarpiece,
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
}
