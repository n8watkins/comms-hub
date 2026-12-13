package dev.n8builds.commshub.push

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.call.CallService
import dev.n8builds.commshub.notify.HubPushParser
import kotlinx.coroutines.runBlocking

/**
 * Receives Telnyx call pushes, and the Comms Hub Worker's notification pushes (notify package), from Firebase Cloud
 * Messaging.
 *
 * Telnyx sends high-priority data messages, which wake the app even when it was
 * swiped away or the phone is in Doze, and give it a short window in which it may
 * start a foreground service. That window is used to start [CallService] at once.
 *
 * Payload values are never logged.
 */
class CommsHubMessagingService : FirebaseMessagingService() {

    private val graph get() = (application as CommsHubApp).graph

    override fun onMessageReceived(message: RemoteMessage) {
        // The Worker's message, voicemail and meeting pushes carry `hub_event`; Telnyx's call pushes never do, so the
        // call path below is unchanged. This thread is Firebase's own: waiting here for the API is allowed.
        if (HubPushParser.isHubPush(message.data)) {
            val push = HubPushParser.parse(message.data)
            if (push == null) Log.i(TAG, "Ignored hub push of an unknown type") else runBlocking { graph.onHubPush(push) }
            return
        }
        when (val push = PushMessageParser.parse(message.data)) {
            is PushMessage.IncomingCall -> {
                if (message.priority != RemoteMessage.PRIORITY_HIGH) {
                    Log.w(TAG, "Call push arrived at normal priority; the phone may ring late")
                }
                if (!CallService.startForPush(this, push)) {
                    Log.w(TAG, "Android did not allow ringing for this push")
                }
            }
            // This method runs on a Firebase worker thread; the controller lives on the main thread.
            is PushMessage.MissedCall, is PushMessage.AnsweredElsewhere -> graph.onMain {
                callController.onCleanupPush(push)
            }
            is PushMessage.Ignored -> Log.i(TAG, "Ignored push: ${push.reason}")
        }
    }

    /** Firebase Messaging 26 and later: the token after FirebaseMessaging.register(). */
    override fun onRegistered(token: String) {
        graph.onMain { onNewPushToken(token) }
    }

    /** Older delivery path for the same token, kept in case a Play services version still uses it. */
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) {
        graph.onMain { onNewPushToken(token) }
    }

    private companion object {
        const val TAG = "CommsHubPush"
    }
}
