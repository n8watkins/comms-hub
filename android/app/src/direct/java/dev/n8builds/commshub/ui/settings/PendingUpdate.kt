package dev.n8builds.commshub.ui.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.update.AppUpdates
import dev.n8builds.commshub.update.UpdateState

/** The version of the build the updater offers or is installing ("0.2.0"), for the About line; null when there is none. */
@Composable
fun pendingUpdateVersion(updates: AppUpdates): String? {
    val state by updates.state.collectAsStateWithLifecycle()
    return (state as? UpdateState.WithBuild)?.build?.versionName
}
