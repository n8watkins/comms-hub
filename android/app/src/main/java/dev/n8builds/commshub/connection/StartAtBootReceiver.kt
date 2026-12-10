package dev.n8builds.commshub.connection

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dev.n8builds.commshub.CommsHubApp

/**
 * Starts the background connection after the phone restarts and after the app is updated,
 * when the owner is signed in and "Stay connected in the background" is on. Both broadcasts
 * allow a foreground service to start from the background; `specialUse` is not one of the
 * types Android 15 forbids from BOOT_COMPLETED.
 *
 * LOCKED_BOOT_COMPLETED is not used: the session is in credential-encrypted storage, which is
 * readable only after the first unlock, and BOOT_COMPLETED comes right after that.
 */
class StartAtBootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED ->
                (context.applicationContext as CommsHubApp).graph.syncBackgroundConnection()
        }
    }
}
