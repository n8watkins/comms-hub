package dev.n8builds.commshub.connection

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.call.CallNotifications

/**
 * Keeps the app running in the background so its Telnyx login stays up between calls.
 *
 * It holds no socket and no call state of its own: the one socket belongs to
 * [dev.n8builds.commshub.telnyx.TelnyxSession], and this service only tells the app graph
 * that it may keep it while the app is closed. Its notification is the quiet
 * "Ready for calls" one on a minimized channel.
 *
 * Foreground service type `specialUse` (Android 14+): a persistent VoIP signaling connection
 * fits no other type. `phoneCall` is for a call in progress and may not start from
 * BOOT_COMPLETED on Android 15+; `dataSync` is limited to 6 hours a day from Android 15 and may
 * not start from BOOT_COMPLETED either. See android/README.md, "Staying connected in the background".
 *
 * If Android kills it, or refuses to start it, calls still ring through push.
 */
class StayConnectedService : Service() {

    private val graph get() = (application as CommsHubApp).graph
    private var foreground = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!graph.backgroundConnectionWanted()) {
            // Signed out or switched off since the start was asked for (or a sticky restart):
            // satisfy the start contract only if Android requires it, then leave.
            if (intent != null) goForeground()
            stop()
            return START_NOT_STICKY
        }
        if (!goForeground()) {
            stop()
            return START_NOT_STICKY
        }
        graph.onBackgroundConnectionStarted()
        return START_STICKY
    }

    private fun goForeground(): Boolean {
        if (foreground) return true
        return try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                0
            }
            ServiceCompat.startForeground(this, CallNotifications.ID_CONNECTION, graph.notifications.connection(), type)
            foreground = true
            true
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException: for example a sticky restart while the app
            // is in the background without the battery exemption. Push still rings.
            Log.w(TAG, "Background connection not allowed now; calls ring through push", e)
            false
        }
    }

    private fun stop() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        foreground = false
        stopSelf()
    }

    override fun onDestroy() {
        graph.onBackgroundConnectionStopped()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "StayConnectedService"

        /** Starts the service. Returns false when Android does not allow it right now. */
        fun start(context: Context): Boolean = try {
            ContextCompat.startForegroundService(context, Intent(context, StayConnectedService::class.java))
            true
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException extends IllegalStateException.
            Log.w(TAG, "Could not start the background connection; calls ring through push", e)
            false
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, StayConnectedService::class.java))
        }
    }
}
