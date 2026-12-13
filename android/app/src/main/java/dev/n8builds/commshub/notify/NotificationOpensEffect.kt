package dev.n8builds.commshub.notify

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.ui.shell.MainTab

/** The tab a notification tap leads to. */
fun OpenTarget.tab(): MainTab = when (this) {
    is OpenTarget.Message -> MainTab.MESSAGES
    is OpenTarget.Meeting -> MainTab.MEETINGS
    is OpenTarget.Texts -> MainTab.MESSAGES
}

/**
 * Switches the main screen to the tab of a tapped notification ([onTab]); the tab's own screen then opens the message
 * or the hold and consumes the target.
 */
@Composable
fun NotificationOpensEffect(opens: NotificationOpens, onTab: (MainTab) -> Unit) {
    val target by opens.pending.collectAsStateWithLifecycle()
    LaunchedEffect(target) { target?.let { onTab(it.tab()) } }
}
