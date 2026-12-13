package dev.n8builds.commshub.call

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import dev.n8builds.commshub.ui.call.CallActivity

/**
 * Reads [SurfaceConditions] on the phone, at the moment a ringing call needs them.
 *
 * Whether one of the app's screens is visible is counted from activity starts and stops, which change at
 * once; `ProcessLifecycleOwner` reports leaving the app only 700 ms later, long enough for a call that
 * arrives just after Home to take over the screen.
 */
class AndroidSurfaceConditions(
    private val context: Context,
    private val notifications: CallNotifications,
) {
    private var startedActivities = 0

    init {
        (context.applicationContext as Application).registerActivityLifecycleCallbacks(
            object : Application.ActivityLifecycleCallbacks {
                override fun onActivityStarted(activity: Activity) {
                    startedActivities++
                }

                override fun onActivityStopped(activity: Activity) {
                    startedActivities = (startedActivities - 1).coerceAtLeast(0)
                }

                override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
                override fun onActivityResumed(activity: Activity) = Unit
                override fun onActivityPaused(activity: Activity) = Unit
                override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
                override fun onActivityDestroyed(activity: Activity) = Unit
            },
        )
    }

    fun read(): SurfaceConditions {
        val power = context.getSystemService(PowerManager::class.java)
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        val fullScreenAllowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE ||
            context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        return SurfaceConditions(
            appOnScreen = startedActivities > 0,
            interactive = power.isInteractive,
            locked = keyguard.isKeyguardLocked,
            callNotificationCanShow = notifications.incomingCallCanShow(),
            fullScreenAllowed = fullScreenAllowed,
        )
    }

    /** Opens the call screen directly; only done while one of the app's screens is visible. */
    fun openCallScreen(): Boolean = try {
        context.startActivity(Intent(context, CallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (e: RuntimeException) {
        Log.w(TAG, "Could not open the call screen", e)
        false
    }

    private companion object {
        const val TAG = "SurfaceConditions"
    }
}
