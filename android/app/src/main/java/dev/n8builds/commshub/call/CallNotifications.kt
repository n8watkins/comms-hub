package dev.n8builds.commshub.call

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import android.graphics.BitmapFactory
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.ui.components.lineIconRes
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.MainActivity
import dev.n8builds.commshub.ui.call.CallActivity
import dev.n8builds.commshub.ui.launch.RequestTrampolineActivity

/**
 * Builds the call notifications.
 *
 * The incoming-call notification shows the call and opens [CallActivity] over the lock screen
 * through its full-screen intent. It makes no sound and does not vibrate itself: the app's own
 * ringer ([RingingController]) plays the ringtone and the vibration while the call rings, so ringing
 * does not depend on how a phone treats notification sounds.
 */
class CallNotifications(private val context: Context) {

    private val manager = NotificationManagerCompat.from(context)

    /**
     * Resolves a call's line id to the line to name, or null when none is worth naming (the account has one line, or
     * the line is not known). Set by the app graph from its line directory.
     */
    var lineFor: (lineId: String?) -> LineInfo? = { null }

    fun createChannels() {
        // Channel settings cannot change once created: the old ringing channel, which carried the
        // ringtone, is replaced by a silent one.
        manager.deleteNotificationChannel(OLD_CHANNEL_INCOMING_WITH_SOUND)
        val incoming = NotificationChannelCompat.Builder(CHANNEL_INCOMING, NotificationManagerCompat.IMPORTANCE_HIGH)
            .setName(context.getString(R.string.channel_incoming_name))
            .setDescription(context.getString(R.string.channel_incoming_description))
            .setSound(null, null)
            .setVibrationEnabled(false)
            .build()
        val ongoing = NotificationChannelCompat.Builder(CHANNEL_ONGOING, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName(context.getString(R.string.channel_ongoing_name))
            .setDescription(context.getString(R.string.channel_ongoing_description))
            .setSound(null, null)
            .setVibrationEnabled(false)
            .build()
        val missed = NotificationChannelCompat.Builder(CHANNEL_MISSED, NotificationManagerCompat.IMPORTANCE_DEFAULT)
            .setName(context.getString(R.string.channel_missed_name))
            .setDescription(context.getString(R.string.channel_missed_description))
            .build()
        // The background connection's ongoing notification: minimized (no status bar icon,
        // collapsed at the bottom of the shade), never makes a sound, vibrates or badges.
        // Android raises a foreground service's minimized channel to low the first time it shows,
        // so it stays visible; the owner can switch this channel off ([connectionChannelSettings])
        // and the service keeps running.
        val connection = NotificationChannelCompat.Builder(CHANNEL_CONNECTION, NotificationManagerCompat.IMPORTANCE_MIN)
            .setName(context.getString(R.string.channel_connection_name))
            .setDescription(context.getString(R.string.channel_connection_description))
            .setSound(null, null)
            .setVibrationEnabled(false)
            .setLightsEnabled(false)
            .setShowBadge(false)
            .build()
        manager.createNotificationChannelsCompat(listOf(incoming, ongoing, missed, connection))
    }

    /** "Ready for calls": the background connection service's notification. Opens the app. */
    fun connection(): Notification {
        val open = PendingIntent.getActivity(
            context,
            REQUEST_CONNECTION_OPEN,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(context, CHANNEL_CONNECTION)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle(context.getString(R.string.notification_connection_title))
            .setContentText(context.getString(R.string.notification_connection_text))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            // Below Android 8 a foreground notification under low priority gets an extra system
            // notice; from Android 8 the minimized channel decides, and this is ignored.
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setLocalOnly(true)
            .setShowWhen(false)
            .setNumber(0)
            .setBadgeIconType(NotificationCompat.BADGE_ICON_NONE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED)
            .setContentIntent(open)
            .build()
    }

    /** The system settings page of the background connection's notification, where it can be switched off. */
    fun connectionChannelSettings(): Intent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL_CONNECTION)

    /** True when the owner switched the background connection's notification off (the app stays connected). */
    fun connectionNotificationHidden(): Boolean =
        !manager.areNotificationsEnabled() ||
            manager.getNotificationChannelCompat(CHANNEL_CONNECTION)?.importance == NotificationManagerCompat.IMPORTANCE_NONE

    /**
     * The ringing call's notification, for the [surface] the call shows on ([IncomingSurfaces]).
     *
     * With the call screen up ([IncomingSurface.CALL_SCREEN]) it is quiet: it stays in the shade and the
     * status bar, as the foreground service needs and as the way back to the call, but shows no banner over
     * the call screen and has no full-screen intent. Otherwise it alerts once, with the full-screen intent.
     * [alertAgain] makes an update alert once more ([IncomingSurfaces.alertsAgain]).
     */
    fun incoming(call: CallSession, surface: IncomingSurface? = null, alertAgain: Boolean = false): Notification {
        val person = personFor(call)
        val fullScreen = activityIntent(REQUEST_FULL_SCREEN, answer = false)
        val answer = activityIntent(REQUEST_ANSWER, answer = true)
        val decline = CallActionReceiver.pendingIntent(context, CallActionReceiver.ACTION_DECLINE, call)
        val line = lineFor(call.lineId)
        val builder = NotificationCompat.Builder(context, CHANNEL_INCOMING)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(displayName(call))
            .setContentText(
                if (line != null) {
                    context.getString(R.string.notification_incoming_text_on_line, line.name)
                } else {
                    context.getString(R.string.notification_incoming_text)
                },
            )
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            // The call service re-posts this notification when the call changes (audio routes found,
            // the push joining a socket call): only the first post may pop up or open the call screen,
            // unless the owner just left the call screen.
            .setOnlyAlertOnce(!alertAgain)
            .setContentIntent(fullScreen)
        if (line != null) {
            // The line's tile beside the text, and its last four digits under the app name.
            line.icon?.let { icon ->
                BitmapFactory.decodeResource(context.resources, lineIconRes(icon))?.let(builder::setLargeIcon)
            }
            line.numberLast4?.let { builder.setSubText(context.getString(R.string.notify_line_digits, it)) }
        }
        if (IncomingSurfaces.isQuiet(surface)) {
            // setSilent() makes NotificationCompat put it in a group that does not alert: no banner and no
            // full-screen launch (Android skips both for a group member that must not alert).
            builder.setSilent(true)
        } else {
            // Not silent: that would also stop the banner and the full-screen screen. The channel has no
            // sound or vibration instead; the app's own ringer rings.
            builder.setFullScreenIntent(fullScreen, true)
        }
        return builder.build()
    }

    /**
     * Whether the incoming-call notification can appear at all.
     *
     * On Android 13+ a self-managed calling app's CallStyle notification needs no notification permission
     * (the app registers with Telecom), so only the "Incoming calls" category switched off hides it; this was
     * checked on an Android 16 emulator with the permission revoked. Before Android 13 switching off the
     * app's notifications hides it too.
     */
    fun incomingCallCanShow(): Boolean {
        val channelOff = manager.getNotificationChannelCompat(CHANNEL_INCOMING)?.importance ==
            NotificationManagerCompat.IMPORTANCE_NONE
        if (channelOff) return false
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU || manager.areNotificationsEnabled()
    }

    fun ongoing(call: CallSession): Notification {
        val hangUp = CallActionReceiver.pendingIntent(context, CallActionReceiver.ACTION_HANG_UP, call)
        val builder = NotificationCompat.Builder(context, CHANNEL_ONGOING)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(displayName(call))
            .setContentText(context.getString(CallText.statusRes(call)))
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(personFor(call), hangUp))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(activityIntent(REQUEST_OPEN, answer = false))
        call.connectedAtMillis?.let { builder.setWhen(it).setShowWhen(true).setUsesChronometer(true) }
        return builder.build()
    }

    /** Shows a missed call. Does nothing if notifications are not allowed. */
    fun showMissedCall(number: String?, name: String?) {
        if (!canNotify()) return
        val shown = number?.let(PhoneNumbers::formatForDisplay) ?: name
            ?: context.getString(R.string.unknown_caller)
        val open = PendingIntent.getActivity(
            context,
            REQUEST_MISSED_OPEN,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(context, CHANNEL_MISSED)
            .setSmallIcon(R.drawable.ic_stat_missed_call)
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(context.getString(R.string.notification_missed_title))
            .setContentText(shown)
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setAutoCancel(true)
            .setContentIntent(open)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
        PhoneNumbers.toE164(number.orEmpty())?.let { e164 ->
            val callBack = PendingIntent.getActivity(
                context,
                REQUEST_MISSED_CALL_BACK + e164.hashCode(),
                // Fills the keypad; the owner taps Call. Only the app can reach the trampoline.
                RequestTrampolineActivity.dialIntent(context, e164, place = false),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            builder.addAction(R.drawable.ic_stat_call, context.getString(R.string.action_call_back), callBack)
        }
        @Suppress("MissingPermission") // Checked by canNotify().
        manager.notify(MISSED_ID_BASE + (shown.hashCode() and 0xFFFF), builder.build())
    }

    fun cancel(id: Int) = manager.cancel(id)

    /** Replaces a notification that is already showing (the foreground call notification). */
    fun update(id: Int, notification: Notification) {
        if (!canNotify()) return
        @Suppress("MissingPermission") // Checked by canNotify().
        manager.notify(id, notification)
    }

    fun canNotify(): Boolean {
        val permitted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        return permitted && manager.areNotificationsEnabled()
    }

    private fun activityIntent(requestCode: Int, answer: Boolean): PendingIntent {
        val intent = Intent(context, CallActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(CallActivity.EXTRA_ANSWER, answer)
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun personFor(call: CallSession): Person = Person.Builder()
        .setName(displayName(call))
        .setImportant(true)
        .apply { call.remoteNumber?.let { setUri("tel:$it") } }
        .build()

    private fun displayName(call: CallSession): String = CallText.displayName(call)
        ?: context.getString(R.string.unknown_caller)

    companion object {
        /** Silent: the app's own ringer plays the ringtone and the vibration. */
        const val CHANNEL_INCOMING = "incoming_calls_v2"
        private const val OLD_CHANNEL_INCOMING_WITH_SOUND = "incoming_calls_v1"
        const val CHANNEL_ONGOING = "ongoing_calls_v1"
        const val CHANNEL_MISSED = "missed_calls_v1"
        const val CHANNEL_CONNECTION = "background_connection_v1"

        const val ID_INCOMING = 1001
        const val ID_ONGOING = 1002
        const val ID_CONNECTION = 1003
        const val ID_TEST_RING = 1004
        private const val MISSED_ID_BASE = 2000

        private const val REQUEST_FULL_SCREEN = 10
        private const val REQUEST_ANSWER = 11
        private const val REQUEST_OPEN = 12
        private const val REQUEST_MISSED_OPEN = 13
        private const val REQUEST_CONNECTION_OPEN = 14
        private const val REQUEST_MISSED_CALL_BACK = 100
    }
}
