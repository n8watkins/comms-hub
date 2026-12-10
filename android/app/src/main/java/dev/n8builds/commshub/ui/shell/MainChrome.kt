package dev.n8builds.commshub.ui.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.Contacts
import androidx.compose.material.icons.filled.Dialpad
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Voicemail
import androidx.compose.material.icons.outlined.Contacts
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.vector.ImageVector
import dev.n8builds.commshub.R
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.call.CallText
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** The four tabs of the bottom navigation. Setup is not a tab: it opens from the gear in the top bar. */
enum class MainTab(val label: Int, val icon: ImageVector, val selectedIcon: ImageVector) {
    CALLS(R.string.tab_calls, Icons.Outlined.History, Icons.Filled.History),
    KEYPAD(R.string.tab_keypad, Icons.Outlined.Dialpad, Icons.Filled.Dialpad),
    VOICEMAIL(R.string.tab_voicemail, Icons.Outlined.Voicemail, Icons.Filled.Voicemail),
    CONTACTS(R.string.tab_contacts, Icons.Outlined.Contacts, Icons.Filled.Contacts),
}

/**
 * What a tab's screen puts around its list: the top bar, the bottom navigation and the snackbar host.
 * A list opened from a tab (one call, one contact) is a full screen of its own and does not use it.
 */
@Immutable
class TabChrome(
    val topBar: @Composable () -> Unit,
    val bottomBar: @Composable () -> Unit,
    val snackbarHost: @Composable () -> Unit,
) {
    companion object {
        /** Builds the chrome the app uses for every tab. */
        fun standard(
            selected: MainTab,
            onSelect: (MainTab) -> Unit,
            setupItemsMissing: Int,
            onOpenSetup: () -> Unit,
            activeCall: CallSession?,
            onReturnToCall: () -> Unit,
            snackbarHostState: SnackbarHostState,
        ) = TabChrome(
            topBar = { MainTopBar(setupItemsMissing, onOpenSetup, activeCall, onReturnToCall) },
            bottomBar = { MainNavigationBar(selected, onSelect) },
            snackbarHost = { SnackbarHost(snackbarHostState) },
        )
    }
}

/** The app name and the gear for Setup (with a dot while something still needs the owner's OK); a banner while a call is on. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainTopBar(
    setupItemsMissing: Int,
    onOpenSetup: () -> Unit,
    activeCall: CallSession?,
    onReturnToCall: () -> Unit,
) {
    Column {
        TopAppBar(
            title = { Text(stringResource(R.string.app_name), style = MaterialTheme.typography.titleLarge) },
            actions = {
                IconButton(onClick = onOpenSetup) {
                    BadgedBox(badge = { if (setupItemsMissing > 0) Badge() }) {
                        Icon(Icons.Outlined.Settings, contentDescription = stringResource(R.string.setup_title))
                    }
                }
            },
        )
        if (activeCall != null && !activeCall.isEnded) {
            ReturnToCallBanner(activeCall, onReturnToCall)
        }
    }
}

@Composable
fun MainNavigationBar(selected: MainTab, onSelect: (MainTab) -> Unit) {
    NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceContainer) {
        MainTab.entries.forEach { tab ->
            val isSelected = tab == selected
            NavigationBarItem(
                selected = isSelected,
                onClick = { onSelect(tab) },
                icon = {
                    Icon(
                        if (isSelected) tab.selectedIcon else tab.icon,
                        contentDescription = null,
                    )
                },
                label = { Text(stringResource(tab.label), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            )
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
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp).heightIn(min = 56.dp),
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
