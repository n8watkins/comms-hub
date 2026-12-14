package dev.n8builds.commshub.ui.call

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material.icons.outlined.BluetoothAudio
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Headset
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.MicOff
import androidx.compose.material.icons.outlined.PhoneInTalk
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconToggleButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.call.AudioEndpoint
import dev.n8builds.commshub.call.AudioRoute
import dev.n8builds.commshub.call.CallPhase
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.call.CallText
import androidx.compose.ui.semantics.contentDescription
import dev.n8builds.commshub.data.LineVisibility
import dev.n8builds.commshub.ui.components.Dialpad
import dev.n8builds.commshub.ui.components.LineTile
import dev.n8builds.commshub.ui.components.LocalLines
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** The incoming-call and in-call screen. */
@Composable
fun CallScreen(
    call: CallSession,
    nowMillis: Long,
    onAnswer: () -> Unit,
    onDecline: () -> Unit,
    onHangUp: () -> Unit,
    onMute: (Boolean) -> Unit,
    onToggleSpeaker: () -> Unit,
    onSelectEndpoint: (String) -> Unit,
    onDtmf: (Char) -> Unit,
) {
    var showKeypad by rememberSaveable { mutableStateOf(false) }
    var tones by rememberSaveable { mutableStateOf("") }
    val inCallControls = !call.isRinging && !call.isEnded

    Surface(color = MaterialTheme.colorScheme.surfaceContainerLowest, modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .padding(horizontal = 24.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            CallHeader(call = call, nowMillis = nowMillis, compact = showKeypad && inCallControls)

            Spacer(Modifier.weight(1f))

            when {
                call.isRinging -> RingingActions(onAnswer = onAnswer, onDecline = onDecline)
                showKeypad && inCallControls -> {
                    Text(
                        text = tones,
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.StartEllipsis,
                        modifier = Modifier.heightIn(min = 40.dp),
                    )
                    Spacer(Modifier.height(8.dp))
                    Dialpad(
                        onKey = { key ->
                            tones = (tones + key).takeLast(MAX_TONES_SHOWN)
                            onDtmf(key)
                        },
                        allowPlus = false,
                        keySize = 68.dp,
                    )
                    TextButton(onClick = { showKeypad = false }, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.call_hide_keypad))
                    }
                    Spacer(Modifier.height(8.dp))
                    HangUpButton(enabled = true, onClick = onHangUp)
                }
                else -> {
                    InCallControls(
                        call = call,
                        enabled = inCallControls,
                        onMute = onMute,
                        onKeypad = { showKeypad = true },
                        onToggleSpeaker = onToggleSpeaker,
                        onSelectEndpoint = onSelectEndpoint,
                    )
                    Spacer(Modifier.height(40.dp))
                    HangUpButton(enabled = !call.isEnded, onClick = onHangUp)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun CallHeader(call: CallSession, nowMillis: Long, compact: Boolean) {
    val name = CallText.displayName(call) ?: stringResource(R.string.unknown_caller)
    // The line row already says which line; the generic "Business line" / "From your business number" would double it.
    val lineShown = LineVisibility.callLine(call.lineId, LocalLines.current) != null
    val status = if (call.phase == CallPhase.Active) {
        call.elapsedSeconds(nowMillis)?.let(CallText::formatDuration) ?: stringResource(R.string.call_status_active)
    } else {
        stringResource(CallText.statusRes(call))
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth().padding(top = if (compact) 8.dp else 48.dp),
    ) {
        if (!compact) {
            Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.size(112.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        Icons.Outlined.Person,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.size(56.dp),
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        Text(
            text = name,
            style = if (compact) MaterialTheme.typography.titleLarge else MaterialTheme.typography.headlineLarge,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        CallText.secondaryLine(call)?.let {
            Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        CallLine(call)
        Text(
            text = status,
            style = MaterialTheme.typography.titleMedium,
            color = if (call.isEnded) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        val failureDetail = call.failure?.takeIf { call.isEnded }?.let(CallText::failureDetailRes)
        when {
            failureDetail != null -> Text(
                text = stringResource(failureDetail),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = 24.dp).semantics { liveRegion = LiveRegionMode.Polite },
            )
            lineShown -> Unit
            call.isRinging -> Text(
                text = stringResource(R.string.call_via_business_line),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            // An outgoing call shows the business number as caller id, never this phone's own number.
            !call.isIncoming && !call.isEnded -> Text(
                text = stringResource(R.string.call_from_business_line),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/**
 * The business line the call is on: its icon and "<name> line" for an incoming call, "From the <name> line" for an
 * outgoing one. Nothing is drawn unless the call has a line the app knows and the account has two or more lines.
 */
@Composable
private fun CallLine(call: CallSession) {
    val line = LineVisibility.callLine(call.lineId, LocalLines.current) ?: return
    val text = stringResource(if (call.isIncoming) R.string.line_ringing_on else R.string.call_from_line, line.name)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = text },
    ) {
        LineTile(line, size = 24.dp)
        Text(text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
        line.numberLast4?.let {
            Text(it, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun RingingActions(onAnswer: () -> Unit, onDecline: () -> Unit) {
    val colors = LocalCallColors.current
    Row(
        modifier = Modifier.fillMaxWidth().widthIn(max = 420.dp).padding(bottom = 24.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
    ) {
        RoundAction(
            icon = Icons.Filled.CallEnd,
            label = stringResource(R.string.call_decline),
            container = colors.hangUp,
            content = colors.onHangUp,
            onClick = onDecline,
        )
        RoundAction(
            icon = Icons.Filled.Call,
            label = stringResource(R.string.call_answer),
            container = colors.answer,
            content = colors.onAnswer,
            onClick = onAnswer,
        )
    }
}

@Composable
private fun InCallControls(
    call: CallSession,
    enabled: Boolean,
    onMute: (Boolean) -> Unit,
    onKeypad: () -> Unit,
    onToggleSpeaker: () -> Unit,
    onSelectEndpoint: (String) -> Unit,
) {
    var routeMenu by rememberSaveable { mutableStateOf(false) }
    val routes = call.availableEndpoints
    val current = call.currentEndpoint
    // With a headset connected there are more than two places for the audio: offer a list.
    val chooser = routes.size > 2
    val audioIcon = when (current?.route) {
        AudioRoute.BLUETOOTH -> Icons.Outlined.BluetoothAudio
        AudioRoute.WIRED_HEADSET -> Icons.Outlined.Headset
        AudioRoute.SPEAKER -> Icons.AutoMirrored.Outlined.VolumeUp
        else -> if (chooser) Icons.Outlined.PhoneInTalk else Icons.AutoMirrored.Outlined.VolumeUp
    }
    val audioLabel = if (chooser) {
        current?.let { routeLabel(it) } ?: stringResource(R.string.call_audio)
    } else {
        stringResource(R.string.call_speaker)
    }

    Row(
        modifier = Modifier.fillMaxWidth().widthIn(max = 420.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
    ) {
        ToggleAction(
            icon = if (call.muted) Icons.Outlined.MicOff else Icons.Outlined.Mic,
            label = stringResource(if (call.muted) R.string.call_unmute else R.string.call_mute),
            checked = call.muted,
            enabled = enabled,
            onCheckedChange = { onMute(it) },
        )
        ToggleAction(
            icon = Icons.Outlined.Dialpad,
            label = stringResource(R.string.call_keypad),
            checked = false,
            enabled = enabled && call.phase == CallPhase.Active,
            onCheckedChange = { onKeypad() },
        )
        Box {
            ToggleAction(
                icon = audioIcon,
                label = audioLabel,
                checked = current?.route == AudioRoute.SPEAKER || (chooser && current?.route != AudioRoute.EARPIECE),
                enabled = enabled && routes.isNotEmpty(),
                onCheckedChange = { if (chooser) routeMenu = true else onToggleSpeaker() },
            )
            DropdownMenu(expanded = routeMenu, onDismissRequest = { routeMenu = false }) {
                routes.forEach { endpoint ->
                    DropdownMenuItem(
                        text = { Text(routeLabel(endpoint)) },
                        leadingIcon = { Icon(routeIcon(endpoint.route), contentDescription = null) },
                        trailingIcon = if (endpoint.id == current?.id) {
                            {
                                Icon(
                                    Icons.Outlined.Check,
                                    contentDescription = stringResource(R.string.call_route_selected),
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                            }
                        } else {
                            null
                        },
                        onClick = {
                            routeMenu = false
                            onSelectEndpoint(endpoint.id)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun routeLabel(endpoint: AudioEndpoint): String = when (endpoint.route) {
    AudioRoute.EARPIECE -> stringResource(R.string.call_route_phone)
    AudioRoute.SPEAKER -> stringResource(R.string.call_speaker)
    AudioRoute.WIRED_HEADSET -> stringResource(R.string.call_route_headset)
    AudioRoute.BLUETOOTH, AudioRoute.OTHER -> endpoint.name.ifBlank { stringResource(R.string.call_route_bluetooth) }
}

private fun routeIcon(route: AudioRoute): ImageVector = when (route) {
    AudioRoute.EARPIECE -> Icons.Outlined.PhoneInTalk
    AudioRoute.SPEAKER -> Icons.AutoMirrored.Outlined.VolumeUp
    AudioRoute.BLUETOOTH, AudioRoute.OTHER -> Icons.Outlined.BluetoothAudio
    AudioRoute.WIRED_HEADSET -> Icons.Outlined.Headset
}

@Composable
private fun ToggleAction(
    icon: ImageVector,
    label: String,
    checked: Boolean,
    enabled: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledTonalIconToggleButton(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
            modifier = Modifier.size(72.dp),
        ) {
            Icon(icon, contentDescription = label, modifier = Modifier.size(28.dp))
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 96.dp),
        )
    }
}

@Composable
private fun RoundAction(icon: ImageVector, label: String, container: Color, content: Color, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledIconButton(
            onClick = onClick,
            colors = IconButtonDefaults.filledIconButtonColors(containerColor = container, contentColor = content),
            modifier = Modifier.size(76.dp),
        ) {
            Icon(icon, contentDescription = label, modifier = Modifier.size(34.dp))
        }
        Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
private fun HangUpButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = LocalCallColors.current
    FilledIconButton(
        onClick = onClick,
        enabled = enabled,
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.hangUp, contentColor = colors.onHangUp),
        modifier = Modifier.size(76.dp),
    ) {
        Icon(Icons.Filled.CallEnd, contentDescription = stringResource(R.string.call_hang_up), modifier = Modifier.size(34.dp))
    }
}

private const val MAX_TONES_SHOWN = 24
