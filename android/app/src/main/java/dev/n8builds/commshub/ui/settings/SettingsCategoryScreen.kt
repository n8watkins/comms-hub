package dev.n8builds.commshub.ui.settings

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.phone.PhoneNumbers

/**
 * One category of Settings on its own screen, with a back arrow. Every row is wrapped in [Setting] with its key from
 * [SettingsIndex], so search can open the screen at that row. Blocked numbers is its own screen (see [SettingsSlots.blocked]).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsCategoryScreen(
    category: SettingsCategory,
    state: SettingsState,
    slots: SettingsSlots,
    actions: SettingsActions,
    highlight: SettingKey?,
    onBack: () -> Unit,
    scroll: ScrollState,
) {
    if (category == SettingsCategory.BLOCKED) {
        slots.blocked(onBack)
        return
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(category.title)) },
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
                .verticalScroll(scroll)
                .navigationBarsPadding()
                .padding(top = 8.dp, bottom = 24.dp),
        ) {
            when (category) {
                SettingsCategory.HOURS -> HoursPage(slots, highlight)
                SettingsCategory.RINGING -> RingingPage(state, slots, actions, highlight)
                SettingsCategory.PHONE_SETUP -> PhoneSetupPage(state, actions, highlight)
                SettingsCategory.ACCOUNT -> AccountPage(state, actions, highlight)
                SettingsCategory.ABOUT -> AboutPage(state, slots, highlight)
                SettingsCategory.BLOCKED -> Unit
            }
        }
    }
}

@Composable
private fun HoursPage(slots: SettingsSlots, highlight: SettingKey?) {
    // The Hours editor draws the switch and the week as one piece, with one dialog; both keys point at it.
    SettingsCard {
        Setting(SettingKey.HOURS_TAKE_ALL, SettingKey.HOURS_WEEK, highlight = highlight) { slots.hours() }
    }
}

@Composable
private fun RingingPage(state: SettingsState, slots: SettingsSlots, actions: SettingsActions, highlight: SettingKey?) {
    SettingsGroupHeading(stringResource(R.string.settings_ringing_sound))
    SettingsCard {
        Setting(SettingKey.RINGTONE, highlight = highlight) { slots.ringtone() }
        Setting(SettingKey.TEST_RING, highlight = highlight) { slots.testRing() }
    }
    SettingsGroupHeading(stringResource(R.string.settings_ringing_connection))
    SettingsCard {
        Setting(SettingKey.STAY_CONNECTED, highlight = highlight) {
            SwitchRow(
                icon = Icons.Outlined.Sync,
                title = stringResource(R.string.setup_stay_connected_title),
                body = stringResource(R.string.setup_stay_connected_body),
                checked = state.stayConnected,
                onCheckedChange = actions.onStayConnectedChange,
            )
        }
        Setting(SettingKey.HIDE_CONNECTION, highlight = highlight) { slots.hideConnection() }
    }
}

@Composable
private fun PhoneSetupPage(state: SettingsState, actions: SettingsActions, highlight: SettingKey?) {
    SettingsIntro(stringResource(R.string.setup_intro))
    SettingsCard {
        if (!state.pushConfigured) {
            Setting(SettingKey.PUSH, highlight = highlight) {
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
        }
        state.requirements.forEach { requirement ->
            val copy = copyFor(requirement.requirement)
            Setting(keyFor(requirement.requirement), highlight = highlight) {
                RequirementRow(
                    icon = copy.icon,
                    title = stringResource(copy.title),
                    body = stringResource(copy.body),
                    satisfied = requirement.satisfied,
                    optional = requirement.optional,
                    action = stringResource(copy.action),
                    onAction = { actions.onFix(requirement) },
                )
            }
        }
    }
}

@Composable
private fun AccountPage(state: SettingsState, actions: SettingsActions, highlight: SettingKey?) {
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    state.account?.let { account ->
        SettingsCard {
            if (account.email.isNotBlank()) {
                Setting(SettingKey.GOOGLE_ACCOUNT, highlight = highlight) {
                    InfoRow(Icons.Outlined.AlternateEmail, stringResource(R.string.setup_account_google), account.email)
                }
            }
            Setting(SettingKey.CALLER_ID, highlight = highlight) {
                InfoRow(
                    Icons.Outlined.Phone,
                    stringResource(R.string.setup_account_caller_id),
                    account.businessNumber?.let(PhoneNumbers::formatForDisplay) ?: stringResource(R.string.setup_account_no_number),
                )
            }
        }
        Spacer(Modifier.height(12.dp))
    }
    SettingsCard {
        Setting(SettingKey.SIGN_OUT, highlight = highlight) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) { confirmSignOut = true }
                    .heightIn(min = 56.dp)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Icon(Icons.AutoMirrored.Outlined.Logout, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(24.dp))
                Text(stringResource(R.string.setup_sign_out), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.error)
            }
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
                    actions.onSignOut()
                }) { Text(stringResource(R.string.setup_sign_out)) }
            },
            dismissButton = {
                TextButton(onClick = { confirmSignOut = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}

@Composable
private fun AboutPage(state: SettingsState, slots: SettingsSlots, highlight: SettingKey?) {
    // The direct build's update card ("Version X is ready"), the same one the Calls tab shows; nothing when up to date.
    Column(modifier = Modifier.padding(horizontal = 12.dp).padding(bottom = 8.dp)) { slots.updateCard() }
    SettingsCard {
        Setting(SettingKey.VERSION, highlight = highlight) {
            // Which build this is, so a report ("it does X on 0.1.4") can be matched to an update.
            InfoRow(
                Icons.Outlined.Info,
                stringResource(R.string.settings_version_title),
                stringResource(R.string.settings_version_value, state.versionName, state.versionCode),
            )
        }
    }
}
