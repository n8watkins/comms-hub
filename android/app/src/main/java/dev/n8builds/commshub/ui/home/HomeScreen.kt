package dev.n8builds.commshub.ui.home

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Backspace
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.outlined.Contacts
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.call.CallText
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.components.Dialpad
import dev.n8builds.commshub.ui.theme.LocalCallColors

/**
 * The main screen: connection status, anything that still needs the user's OK,
 * and the dial pad.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    status: HomeStatus,
    callerIdNumber: String?,
    activeCall: CallSession?,
    setupItemsMissing: Int,
    dialed: String,
    onDialedChange: (String) -> Unit,
    onCall: () -> Unit,
    onRetry: () -> Unit,
    onOpenSetup: () -> Unit,
    onReturnToCall: () -> Unit,
    snackbarHostState: SnackbarHostState,
    /** The update card under the status line; empty in store builds and when there is no update. */
    updateRow: @Composable () -> Unit = {},
    onOpenCalls: () -> Unit = {},
    onOpenVoicemail: () -> Unit = {},
    onOpenContacts: () -> Unit = {},
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.app_name)) },
                actions = {
                    IconButton(onClick = onOpenCalls) {
                        Icon(Icons.Outlined.History, contentDescription = stringResource(R.string.history_open))
                    }
                    IconButton(onClick = onOpenVoicemail) {
                        Icon(Icons.Outlined.Voicemail, contentDescription = stringResource(R.string.voicemail_open))
                    }
                    IconButton(onClick = onOpenContacts) {
                        Icon(Icons.Outlined.Contacts, contentDescription = stringResource(R.string.contacts_open))
                    }
                    IconButton(onClick = onOpenSetup) {
                        BadgedBox(badge = { if (setupItemsMissing > 0) Badge() }) {
                            Icon(Icons.Outlined.Settings, contentDescription = stringResource(R.string.setup_title))
                        }
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (activeCall != null && !activeCall.isEnded) {
                ReturnToCallBanner(activeCall, onReturnToCall)
                Spacer(Modifier.height(8.dp))
            }
            StatusLine(status = status, callerIdNumber = callerIdNumber, onRetry = onRetry)
            if (setupItemsMissing > 0) {
                SetupNeededCard(count = setupItemsMissing, onOpen = onOpenSetup)
            }
            updateRow()

            Spacer(Modifier.weight(1f))
            NumberDisplay(dialed = dialed, onBackspace = {
                onDialedChange(dialed.dropLast(1))
            }, onClear = { onDialedChange("") })
            Spacer(Modifier.height(16.dp))
            Dialpad(onKey = { key ->
                if (dialed.length < MAX_DIAL_LENGTH) onDialedChange(dialed + key)
            })
            Spacer(Modifier.height(20.dp))
            CallButton(enabled = dialed.isNotEmpty(), onClick = onCall)
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun ReturnToCallBanner(call: CallSession, onClick: () -> Unit) {
    val colors = LocalCallColors.current
    Surface(
        onClick = onClick,
        color = colors.answer,
        contentColor = colors.onAnswer,
        shape = MaterialTheme.shapes.large,
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(Icons.Filled.Call, contentDescription = null)
            Text(
                text = stringResource(
                    R.string.home_return_to_call,
                    CallText.displayName(call) ?: stringResource(R.string.unknown_caller),
                ),
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun SetupNeededCard(count: Int, onOpen: () -> Unit) {
    Card(
        onClick = onOpen,
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.errorContainer,
            contentColor = MaterialTheme.colorScheme.onErrorContainer,
        ),
        modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
    ) {
        Row(
            modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(Icons.Outlined.WarningAmber, contentDescription = null)
            Text(
                text = pluralStringResource(R.plurals.home_setup_needed, count, count),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onOpen, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.home_setup_fix))
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun NumberDisplay(dialed: String, onBackspace: () -> Unit, onClear: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Spacer(Modifier.size(48.dp))
        Text(
            text = if (dialed.isEmpty()) stringResource(R.string.home_dial_hint) else PhoneNumbers.formatAsTyped(dialed),
            style = if (dialed.isEmpty()) MaterialTheme.typography.titleMedium else MaterialTheme.typography.headlineLarge,
            color = if (dialed.isEmpty()) {
                MaterialTheme.colorScheme.onSurfaceVariant
            } else {
                MaterialTheme.colorScheme.onSurface
            },
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.StartEllipsis,
            modifier = Modifier.weight(1f),
        )
        Box(modifier = Modifier.size(48.dp), contentAlignment = Alignment.Center) {
            if (dialed.isNotEmpty()) {
                val description = stringResource(R.string.home_backspace)
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .combinedClickable(
                            role = Role.Button,
                            onClickLabel = description,
                            onClick = onBackspace,
                            onLongClick = onClear,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.AutoMirrored.Outlined.Backspace,
                        contentDescription = description,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun CallButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = LocalCallColors.current
    FilledIconButton(
        onClick = onClick,
        enabled = enabled,
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = colors.answer,
            contentColor = colors.onAnswer,
        ),
        modifier = Modifier.size(72.dp),
    ) {
        Icon(
            Icons.Filled.Call,
            contentDescription = stringResource(R.string.home_call),
            modifier = Modifier.size(32.dp),
        )
    }
}

private const val MAX_DIAL_LENGTH = 20

@Composable
fun rememberSnackbarHostState(): SnackbarHostState = remember { SnackbarHostState() }
