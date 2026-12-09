package dev.n8builds.commshub.update

import android.content.Context
import dev.n8builds.commshub.data.SessionStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow

/**
 * The store flavor's stand-in for the in-app updater: Google Play forbids an app updating itself,
 * so this build checks nothing, downloads nothing and has no install permission. It has the same
 * name and constructor as the `direct` flavor's [AppUpdates], so the shared code does not change.
 */
@Suppress("UNUSED_PARAMETER", "unused")
class AppUpdates(
    context: Context,
    scope: CoroutineScope,
    sessionStore: SessionStore,
    inCall: () -> Boolean,
    online: () -> Boolean,
    backgroundConnection: StateFlow<Boolean>,
) {
    fun start() = Unit
}
