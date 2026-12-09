package dev.n8builds.commshub.system

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/** One thing the phone must allow before calls work reliably. */
enum class Requirement {
    NOTIFICATIONS,
    MICROPHONE,
    FULL_SCREEN,
    BLUETOOTH,
    BATTERY,
}

/** How the app asks for a requirement. */
sealed interface Fix {
    /** A runtime permission dialog. */
    data class Permission(val permission: String) : Fix

    /** A system settings screen. */
    data class Settings(val intent: Intent) : Fix
}

data class RequirementState(
    val requirement: Requirement,
    val satisfied: Boolean,
    /** Optional rows do not count against "ready for calls". */
    val optional: Boolean,
    val fix: Fix,
)

/** Reads the permissions and system settings that decide whether calls can ring and connect. */
class DeviceReadiness(private val context: Context) {

    fun check(): List<RequirementState> = buildList {
        add(
            RequirementState(
                requirement = Requirement.NOTIFICATIONS,
                satisfied = notificationsAllowed(),
                optional = false,
                fix = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    Fix.Permission(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    Fix.Settings(notificationSettings())
                },
            ),
        )
        add(
            RequirementState(
                requirement = Requirement.MICROPHONE,
                satisfied = granted(Manifest.permission.RECORD_AUDIO),
                optional = false,
                fix = Fix.Permission(Manifest.permission.RECORD_AUDIO),
            ),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            add(
                RequirementState(
                    requirement = Requirement.FULL_SCREEN,
                    satisfied = context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent(),
                    optional = false,
                    fix = Fix.Settings(
                        Intent(
                            Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                            Uri.fromParts("package", context.packageName, null),
                        ),
                    ),
                ),
            )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            add(
                RequirementState(
                    requirement = Requirement.BLUETOOTH,
                    satisfied = granted(Manifest.permission.BLUETOOTH_CONNECT),
                    optional = true,
                    fix = Fix.Permission(Manifest.permission.BLUETOOTH_CONNECT),
                ),
            )
        }
        add(
            RequirementState(
                requirement = Requirement.BATTERY,
                satisfied = batteryUnrestricted(),
                optional = false,
                fix = Fix.Settings(batteryExemptionRequest()),
            ),
        )
    }

    fun notificationsAllowed(): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || granted(Manifest.permission.POST_NOTIFICATIONS))

    fun microphoneAllowed(): Boolean = granted(Manifest.permission.RECORD_AUDIO)

    fun batteryUnrestricted(): Boolean =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    /** Opens this app's page in system settings, for permissions the user denied for good. */
    fun appDetailsSettings(): Intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.fromParts("package", context.packageName, null),
    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun notificationSettings(): Intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)

    /**
     * The one-tap "Allow this app to run in the background?" dialog.
     *
     * Google Play limits this permission to apps whose core function needs it;
     * VoIP calling is one of the listed acceptable uses. The app is sideloaded anyway.
     */
    @SuppressLint("BatteryLife")
    private fun batteryExemptionRequest(): Intent = Intent(
        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
        Uri.fromParts("package", context.packageName, null),
    )

    private fun granted(permission: String): Boolean =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
}
