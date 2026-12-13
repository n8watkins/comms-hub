package dev.n8builds.commshub.ui.settings

import androidx.compose.runtime.Composable
import dev.n8builds.commshub.update.AppUpdates

/** Store builds update through Google Play: the About line never offers an update. */
@Suppress("UNUSED_PARAMETER", "FunctionOnlyReturningConstant")
@Composable
fun pendingUpdateVersion(updates: AppUpdates): String? = null
