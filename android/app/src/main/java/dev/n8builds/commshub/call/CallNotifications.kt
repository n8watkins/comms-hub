package dev.n8builds.commshub.call

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import dev.n8builds.commshub.R
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.MainActivity
import dev.n8builds.commshub.ui.call.CallActivity

/**
 * Builds the call notifications.
 *
 * The incoming-call notification is the ringer: its channel plays the system
 * ringtone with ringtone audio attributes, so Android applies the user's ringer
 * mode (silent, vibrate, Do Not Disturb) exactly as for a normal phone call, and
 * [Notification.FLAG_INSISTENT] repeats it until the call is answered, declined or gone.
 * Its full-screen intent opens [CallActivity] over the lock screen.
 */
class CallNotifications(private val context: Context) {

    private val manager = NotificationManagerCompat.from(context)

    fun createChannels() {
        val ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        val ringAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        val incoming = NotificationChannelCompat.Builder(CHANNEL_INCOMING, NotificationManagerCompat.IMPORTANCE_HIGH)
            .setName(context.getString(R.string.channel_incoming_name))
            .setDescription(context.getString(R.string.channel_incoming_description))
            .setSound(ringtone, ringAttributes)
            .setVibrationEnabled(true)
            .setVibrationPattern(longArrayOf(0, 1000, 1000))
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
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(context.getString(R.string.notification_connection_title))
            .setContentText(context.getString(R.string.notification_connection_text))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setNumber(0)
            .setBadgeIconType(NotificationCompat.BADGE_ICON_NONE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED)
            .setContentIntent(open)
            .build()
    }

    fun incoming(call: CallSession): Notification {
        val person = personFor(call)
        val fullScreen = activityIntent(REQUEST_FULL_SCREEN, answer = false)
        val answer = activityIntent(REQUEST_ANSWER, answer = true)
        val decline = CallActionReceiver.pendingIntent(context, CallActionReceiver.ACTION_DECLINE, call)
        val notification = NotificationCompat.Builder(context, CHANNEL_INCOMING)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setColor(ContextCompat.getColor(context, R.color.brand))
            .setContentTitle(displayName(call))
            .setContentText(context.getString(R.string.notification_incoming_text))
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(fullScreen)
            .setFullScreenIntent(fullScreen, true)
            .build()
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        return notification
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
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra(MainActivity.EXTRA_DIAL_NUMBER, e164),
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
        const val CHANNEL_INCOMING = "incoming_calls_v1"
        const val CHANNEL_ONGOING = "ongoing_calls_v1"
        const val CHANNEL_MISSED = "missed_calls_v1"
        const val CHANNEL_CONNECTION = "background_connection_v1"

        const val ID_INCOMING = 1001
        const val ID_ONGOING = 1002
        const val ID_CONNECTION = 1003
        private const val MISSED_ID_BASE = 2000

        private const val REQUEST_FULL_SCREEN = 10
        private const val REQUEST_ANSWER = 11
        private const val REQUEST_OPEN = 12
        private const val REQUEST_MISSED_OPEN = 13
        private const val REQUEST_CONNECTION_OPEN = 14
        private const val REQUEST_MISSED_CALL_BACK = 100
    }
}
