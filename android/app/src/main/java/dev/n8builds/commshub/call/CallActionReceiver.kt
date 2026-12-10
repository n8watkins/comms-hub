package dev.n8builds.commshub.call

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.telnyx.TelnyxSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Handles Decline and Hang up from the call notification, without opening the app.
 *
 * Normally the call is still in memory and the controller does the work. If the
 * process was restarted in between, a Decline still works: the notification carries
 * the push metadata, and the call is declined through Telnyx's decline-push login.
 */
class CallActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val graph = (context.applicationContext as CommsHubApp).graph
        val controller = graph.callController
        val localId = intent.getStringExtra(EXTRA_LOCAL_ID)
        val current = controller.state.value

        if (localId == RingingController.TEST_KEY) {
            // Decline on the Settings "Test ring": nothing to tell Telnyx.
            graph.testRing.stop()
            return
        }
        if (current != null && current.localId == localId) {
            when (intent.action) {
                ACTION_DECLINE -> controller.decline()
                ACTION_HANG_UP -> controller.hangUp()
            }
            return
        }

        // The call this notification belongs to is not in memory any more.
        graph.notifications.cancel(CallNotifications.ID_INCOMING)
        val metadata = intent.getStringExtra(EXTRA_PUSH_METADATA)
        if (intent.action == ACTION_DECLINE && metadata != null && graph.sessionStore.load() != null) {
            val pending = goAsync()
            CoroutineScope(SupervisorJob() + Dispatchers.Main).launch {
                try {
                    TelnyxSession.declineWithDedicatedClient(
                        context = context,
                        logins = graph.callingTokens,
                        pushMetadata = metadata,
                        fcmToken = graph.sessionStore.fcmToken,
                    )
                } finally {
                    pending.finish()
                }
            }
        }
    }

    companion object {
        const val ACTION_DECLINE = "dev.n8builds.commshub.action.DECLINE"
        const val ACTION_HANG_UP = "dev.n8builds.commshub.action.HANG_UP"
        private const val EXTRA_LOCAL_ID = "local_id"
        private const val EXTRA_PUSH_METADATA = "push_metadata"

        fun pendingIntent(context: Context, action: String, call: CallSession): PendingIntent {
            val intent = Intent(context, CallActionReceiver::class.java)
                .setAction(action)
                .putExtra(EXTRA_LOCAL_ID, call.localId)
            call.pushMetadata?.let { intent.putExtra(EXTRA_PUSH_METADATA, it) }
            val requestCode = if (action == ACTION_DECLINE) 1 else 2
            return PendingIntent.getBroadcast(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
    }
}
