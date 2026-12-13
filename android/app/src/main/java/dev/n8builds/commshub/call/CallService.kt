package dev.n8builds.commshub.call

import android.Manifest
import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.push.PushMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * Keeps the app alive and visible for the length of a call.
 *
 * It is a phone-call foreground service whose notification is the call notification:
 * the ringing CallStyle notification while a call rings, then the ongoing one.
 * It renders [CallController.state] and stops itself when the call ends.
 */
class CallService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val graph get() = (application as CommsHubApp).graph
    private var observing = false
    private var shownId: Int? = null
    private var hasMicrophoneType = false

    /** The surface the ringing notification was last posted for, to alert again only on a change. */
    private var renderedSurface: IncomingSurface? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_INCOMING_PUSH) {
            readPush(intent)?.let(graph.callController::onIncomingPush)
        }
        // Android requires startForeground() promptly after startForegroundService(),
        // whatever the outcome, so render now, before anything else can fail.
        val controller = graph.callController
        render(controller.state.value, controller.incomingSurface.value)
        if (!observing) {
            observing = true
            scope.launch { combine(controller.state, controller.incomingSurface, ::Pair).collect { (call, surface) -> render(call, surface) } }
        }
        return START_NOT_STICKY
    }

    /** [surface]: where a ringing incoming call shows ([IncomingSurfaces]); it decides the notification's form. */
    private fun render(call: CallSession?, surface: IncomingSurface?) {
        val notifications = graph.notifications
        val previousSurface = renderedSurface
        renderedSurface = surface.takeIf { call?.isRinging == true }
        when {
            call == null || call.isEnded -> {
                if (shownId == null) {
                    // Started for a call that is already gone: satisfy the contract, then leave.
                    goForeground(CallNotifications.ID_ONGOING, placeholder(), withMicrophone = false)
                }
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                notifications.cancel(CallNotifications.ID_INCOMING)
                shownId = null
                hasMicrophoneType = false
                stopSelf()
            }
            call.isRinging -> {
                val alertAgain = surface != null && IncomingSurfaces.alertsAgain(previousSurface, surface)
                goForeground(CallNotifications.ID_INCOMING, notifications.incoming(call, surface, alertAgain), withMicrophone = false)
            }
            else -> {
                goForeground(CallNotifications.ID_ONGOING, notifications.ongoing(call), withMicrophone = true)
                // Moving the foreground notification to another id leaves the ringing one
                // as a plain notification; removing it stops the ringtone at once.
                notifications.cancel(CallNotifications.ID_INCOMING)
            }
        }
    }

    /**
     * Puts the service in the foreground with this notification.
     *
     * startForeground() is only called when the notification id changes or the
     * microphone type can be added; other updates just replace the notification,
     * because calling startForeground() from the background could lose the
     * microphone type the call already has.
     */
    private fun goForeground(id: Int, notification: Notification, withMicrophone: Boolean) {
        val micGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        // The microphone service type exists from Android 11; on Android 10 phoneCall covers it.
        val wantMicrophone = withMicrophone && micGranted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
        val phoneCall = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
        val needsStart = shownId != id || (wantMicrophone && !hasMicrophoneType)
        if (!needsStart) {
            graph.notifications.update(id, notification)
            return
        }
        if (wantMicrophone) {
            try {
                ServiceCompat.startForeground(
                    this,
                    id,
                    notification,
                    phoneCall or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                )
                hasMicrophoneType = true
                shownId = id
                return
            } catch (e: RuntimeException) {
                // Refused while the app is in the background; the phone-call type alone
                // still keeps the call alive, and Telecom keeps the audio flowing.
                Log.w(TAG, "Microphone foreground type refused, continuing without it", e)
            }
        }
        if (shownId != id || !hasMicrophoneType) {
            ServiceCompat.startForeground(this, id, notification, phoneCall)
        } else {
            graph.notifications.update(id, notification)
        }
        shownId = id
    }

    private fun placeholder(): Notification =
        NotificationCompat.Builder(this, CallNotifications.CHANNEL_ONGOING)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle(getString(R.string.app_name))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .build()

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "CallService"
        private const val ACTION_SHOW = "dev.n8builds.commshub.call.SHOW"
        private const val ACTION_INCOMING_PUSH = "dev.n8builds.commshub.call.INCOMING_PUSH"
        private const val EXTRA_METADATA = "metadata"
        private const val EXTRA_PUSH_CALL_ID = "push_call_id"
        private const val EXTRA_CALLER_NAME = "caller_name"
        private const val EXTRA_CALLER_NUMBER = "caller_number"

        /**
         * Shows the current call. Returns false when Android does not allow a
         * foreground service right now (the app is in the background).
         */
        fun start(context: Context): Boolean = startService(context, Intent(context, CallService::class.java).setAction(ACTION_SHOW))

        /** Rings for a pushed call. Called from the FCM service, inside its start window. */
        fun startForPush(context: Context, push: PushMessage.IncomingCall): Boolean {
            val intent = Intent(context, CallService::class.java)
                .setAction(ACTION_INCOMING_PUSH)
                .putExtra(EXTRA_METADATA, push.metadataJson)
                .putExtra(EXTRA_PUSH_CALL_ID, push.pushCallId)
                .putExtra(EXTRA_CALLER_NAME, push.callerName)
                .putExtra(EXTRA_CALLER_NUMBER, push.callerNumber)
            return startService(context, intent)
        }

        private fun startService(context: Context, intent: Intent): Boolean = try {
            ContextCompat.startForegroundService(context, intent)
            true
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException extends IllegalStateException.
            Log.w(TAG, "Foreground service not allowed now", e)
            false
        }

        private fun readPush(intent: Intent): PushMessage.IncomingCall? {
            val metadata = intent.getStringExtra(EXTRA_METADATA) ?: return null
            val callId = intent.getStringExtra(EXTRA_PUSH_CALL_ID) ?: return null
            return PushMessage.IncomingCall(
                metadataJson = metadata,
                pushCallId = callId,
                callerName = intent.getStringExtra(EXTRA_CALLER_NAME),
                callerNumber = intent.getStringExtra(EXTRA_CALLER_NUMBER),
            )
        }
    }
}
