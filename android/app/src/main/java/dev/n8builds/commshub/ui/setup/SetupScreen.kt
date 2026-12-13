package dev.n8builds.commshub.ui.setup

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.BatteryAlert
import androidx.compose.material.icons.outlined.Bluetooth
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Fullscreen
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.R
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** Everything the phone must allow for calls to ring, plus the signed-in account. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SetupScreen(
    requirements: List<RequirementState>,
    pushConfigured: Boolean,
    stayConnected: Boolean,
    onStayConnectedChange: (Boolean) -> Unit,
    account: AppSession?,
    onFix: (RequirementState) -> Unit,
    onSignOut: () -> Unit,
    onBack: () -> Unit,
    /** "Version 0.1.4 (5)": the build's versionName and versionCode. */
    versionText: String = stringResource(R.string.setup_version, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
    /** The ringtone, hide-notification and test-ring rows; they need the running app, so the caller supplies them. */
    ringingRows: @Composable () -> Unit = {},
    /** The Hours part (ui/hours); it needs the running app, so the caller supplies it. Null leaves the section out. */
    hoursRows: (@Composable () -> Unit)? = null,
    /** The "Blocked numbers" row (ui/blocked); null leaves it out. */
    blockedRow: (@Composable () -> Unit)? = null,
) {
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.setup_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(bottom = 24.dp),
        ) {
            if (hoursRows != null) {
                SectionHeader(stringResource(R.string.hours_section))
                SetupCard { hoursRows() }
                Spacer(Modifier.height(8.dp))
            }
            SectionHeader(stringResource(R.string.setup_section_calls))
            Text(
                text = stringResource(R.string.setup_intro),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp),
            )
            SetupCard {
                SwitchRow(
                    icon = Icons.Outlined.Sync,
                    title = stringResource(R.string.setup_stay_connected_title),
                    body = stringResource(R.string.setup_stay_connected_body),
                    checked = stayConnected,
                    onCheckedChange = onStayConnectedChange,
                )
                ringingRows()
                if (!pushConfigured) {
                    RequirementRow(
                        icon = Icons.Outlined.CloudOff,
                        title = stringResource(R.string.setup_push_title),
                        body = stringResource(R.string.setup_push_body),
                        satisfied = false,
                        optional = false,
                        action = null,
                        onAction = {},
                    )
                }
                requirements.forEach { state ->
                    val copy = copyFor(state.requirement)
                    RequirementRow(
                        icon = copy.icon,
                        title = stringResource(copy.title),
                        body = stringResource(copy.body),
                        satisfied = state.satisfied,
                        optional = state.optional,
                        action = stringResource(copy.action),
                        onAction = { onFix(state) },
                    )
                }
            }

            if (blockedRow != null) {
                Spacer(Modifier.height(8.dp))
                SectionHeader(stringResource(R.string.blocked_section))
                SetupCard { blockedRow() }
            }

            Spacer(Modifier.height(8.dp))
            SectionHeader(stringResource(R.string.setup_section_account))
            SetupCard {
                account?.let {
                    if (it.email.isNotBlank()) AccountLine(stringResource(R.string.setup_account_google), it.email)
                    AccountLine(
                        stringResource(R.string.setup_account_caller_id),
                        it.businessNumber?.let(PhoneNumbers::formatForDisplay) ?: stringResource(R.string.setup_account_no_number),
                    )
                }
                OutlinedButton(
                    onClick = { confirmSignOut = true },
                    modifier = Modifier
                        .padding(horizontal = 16.dp, vertical = 12.dp)
                        .heightIn(min = 48.dp),
                ) {
                    Text(stringResource(R.string.setup_sign_out))
                }
            }

            // Which build this is, so a report ("it does X on 0.1.4") can be matched to an update.
            Text(
                text = versionText,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 24.dp),
            )
        }
    }

    if (confirmSignOut) {
        AlertDialog(
            onDismissRequest = { confirmSignOut = false },
            title = { Text(stringResource(R.string.setup_sign_out_title)) },
            text = { Text(stringResource(R.string.setup_sign_out_body)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmSignOut = false
                    onSignOut()
                }) { Text(stringResource(R.string.setup_sign_out)) }
            },
            dismissButton = {
                TextButton(onClick = { confirmSignOut = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}

private data class RequirementCopy(
    val icon: ImageVector,
    val title: Int,
    val body: Int,
    val action: Int,
)

private fun copyFor(requirement: Requirement): RequirementCopy = when (requirement) {
    Requirement.NOTIFICATIONS -> RequirementCopy(
        Icons.Outlined.Notifications,
        R.string.setup_notifications_title,
        R.string.setup_notifications_body,
        R.string.setup_allow,
    )
    Requirement.MICROPHONE -> RequirementCopy(
        Icons.Outlined.Mic,
        R.string.setup_microphone_title,
        R.string.setup_microphone_body,
        R.string.setup_allow,
    )
    Requirement.FULL_SCREEN -> RequirementCopy(
        Icons.Outlined.Fullscreen,
        R.string.setup_full_screen_title,
        R.string.setup_full_screen_body,
        R.string.setup_open_settings,
    )
    Requirement.BLUETOOTH -> RequirementCopy(
        Icons.Outlined.Bluetooth,
        R.string.setup_bluetooth_title,
        R.string.setup_bluetooth_body,
        R.string.setup_allow,
    )
    Requirement.BATTERY -> RequirementCopy(
        Icons.Outlined.BatteryAlert,
        R.string.setup_battery_title,
        R.string.setup_battery_body,
        R.string.setup_battery_action,
    )
}

@Composable
private fun SectionHeader(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
    )
}

@Composable
private fun RequirementRow(
    icon: ImageVector,
    title: String,
    body: String,
    satisfied: Boolean,
    optional: Boolean,
    action: String?,
    onAction: () -> Unit,
) {
    val colors = LocalCallColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 2.dp).size(24.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (satisfied) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.heightIn(min = 32.dp),
                ) {
                    Icon(
                        Icons.Outlined.CheckCircle,
                        contentDescription = null,
                        tint = colors.connected,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        stringResource(R.string.setup_done),
                        style = MaterialTheme.typography.labelLarge,
                        color = colors.connected,
                    )
                }
            } else if (action != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    FilledTonalButton(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(action)
                    }
                    if (optional) {
                        Text(
                            stringResource(R.string.setup_optional),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

/** A setting that is on or off; the whole row toggles it, as in Android's own Settings. */
@Composable
private fun SwitchRow(
    icon: ImageVector,
    title: String,
    body: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(24.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // The row handles the tap, so the switch itself only shows the state.
        Switch(checked = checked, onCheckedChange = null)
    }
}

@Composable
private fun AccountLine(label: String, value: String) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
    }
}

/** A rounded card holding a group of settings rows, in the same style as the call cards. */
@Composable
private fun SetupCard(content: @Composable () -> Unit) {
    Surface(
        shape = ListCardShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
    ) {
        Column { content() }
    }
}
