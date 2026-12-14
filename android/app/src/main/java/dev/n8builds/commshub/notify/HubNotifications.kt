package dev.n8builds.commshub.notify

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import android.graphics.BitmapFactory
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.ui.components.lineIconRes
import dev.n8builds.commshub.ui.meetings.MeetingText
import java.time.ZoneId
import java.util.Locale

/**
 * The notifications for messages, voicemails and meeting holds, on two channels of their own:
 * "Messages" (default importance: a sound and the status bar, no pop-up) and "Meetings" (high: a pop-up, because a
 * hold expires unless the owner decides).
 *
 * Each notification is tagged with what it is about (`message:<call id>`, `hold:<booking id>`), so reading the message
 * or deciding the hold in the app takes the right one away. Nothing is posted while notifications are off for the app.
 */
class HubNotifications(private val context: Context) {

    private val manager = NotificationManagerCompat.from(context)

    /**
     * Resolves an item's line id to the line to name, or null when none is worth naming (the account has one line, or
     * the line is not known). Set by the app graph from its line directory.
     */
    var lineFor: (lineId: String?) -> LineInfo? = { null }

    private fun NotificationCompat.Builder.nameLine(lineId: String?): NotificationCompat.Builder {
        val line = lineFor(lineId) ?: return this
        setSubText(context.getString(R.string.notify_line_subtext, line.name))
        line.icon?.let { icon -> BitmapFactory.decodeResource(context.resources, lineIconRes(icon))?.let(::setLargeIcon) }
        return this
    }

    fun createChannels() {
        val messages = NotificationChannelCompat.Builder(CHANNEL_MESSAGES, NotificationManagerCompat.IMPORTANCE_DEFAULT)
            .setName(context.getString(R.string.channel_messages_name))
            .setDescription(context.getString(R.string.channel_messages_description))
            .build()
        val meetings = NotificationChannelCompat.Builder(CHANNEL_MEETINGS, NotificationManagerCompat.IMPORTANCE_HIGH)
            .setName(context.getString(R.string.channel_meetings_name))
            .setDescription(context.getString(R.string.channel_meetings_description))
            .build()
        manager.createNotificationChannelsCompat(listOf(messages, meetings))
    }

    /** The system permission (Android 13+) and the app's notification switch. Channel switches are Android's to honor. */
    fun canNotify(): Boolean {
        val permitted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        return permitted && manager.areNotificationsEnabled()
    }

    fun showMessage(content: MessageContent) {
        val title = when {
            content.who == null && content.voicemail -> context.getString(R.string.notify_voicemail_title_generic)
            content.who == null -> context.getString(R.string.notify_message_title_generic)
            content.voicemail -> context.getString(R.string.notify_voicemail_title, content.who)
            else -> context.getString(R.string.notify_message_title, content.who)
        }
        val text = content.summary ?: context.getString(
            if (content.voicemail) R.string.notify_voicemail_text_generic else R.string.notify_message_text_generic,
        )
        val tag = messageTag(content.callId)
        val open = PendingIntent.getActivity(
            context,
            tag.hashCode(),
            NotificationOpens.messageIntent(context, content.callId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_message)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            // Who called and what they said stay off the lock screen until it is unlocked.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(CHANNEL_MESSAGES, R.drawable.ic_stat_message, if (content.voicemail) R.string.notify_voicemail_title_generic else R.string.notify_message_title_generic))
            .setContentIntent(open)
            .setAutoCancel(true)
            .nameLine(content.lineId)
        post(tag, ID_MESSAGE, builder)
    }

    /**
     * A hold waiting for the owner, or the same notification after a Confirm from it ([outcome]): while confirming it
     * has no buttons, after a failure the buttons come back, and an outcome that settles it says so and can be swiped.
     */
    fun showHold(content: HoldContent, outcome: HoldOutcome? = null) {
        val title = content.guest?.let { context.getString(R.string.notify_hold_title, it) } ?: context.getString(R.string.notify_hold_title_generic)
        val text = outcome?.let(::outcomeText) ?: holdText(content)
        val tag = holdTag(content.bookingId)
        val open = PendingIntent.getActivity(
            context,
            tag.hashCode(),
            NotificationOpens.meetingIntent(context, content.bookingId, askDecline = false),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(context, CHANNEL_MEETINGS)
            .setSmallIcon(R.drawable.ic_stat_meeting)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(CHANNEL_MEETINGS, R.drawable.ic_stat_meeting, R.string.notify_hold_title_generic))
            .setContentIntent(open)
            .setAutoCancel(true)
            // An update after a tap must not ring or pop up again.
            .setOnlyAlertOnce(true)
            .nameLine(content.lineId)
        if (outcome == HoldOutcome.Confirming) builder.setProgress(0, 0, true).setOngoing(true)
        if (outcome == null || NotificationDecisions.keepsActions(outcome)) {
            builder.addAction(0, context.getString(R.string.notify_hold_confirm), confirmIntent(content))
            // Declining releases the hold, so it is never done blind: the app opens on the hold and asks first.
            builder.addAction(
                0,
                context.getString(R.string.notify_hold_decline),
                PendingIntent.getActivity(
                    context,
                    tag.hashCode() + 1,
                    NotificationOpens.meetingIntent(context, content.bookingId, askDecline = true),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
        }
        post(tag, ID_HOLD, builder)
    }

    /**
     * The "Texts" channel (default importance, like Messages). It exists only while texting is on: [on] false deletes it,
     * so a phone whose server has texting off shows no texting setting at all.
     */
    fun syncTextsChannel(on: Boolean) {
        if (on) {
            manager.createNotificationChannel(
                NotificationChannelCompat.Builder(CHANNEL_TEXTS, NotificationManagerCompat.IMPORTANCE_DEFAULT)
                    .setName(context.getString(R.string.channel_texts_name))
                    .setDescription(context.getString(R.string.channel_texts_description))
                    .build(),
            )
        } else if (manager.getNotificationChannelCompat(CHANNEL_TEXTS) != null) {
            cancelTexts()
            manager.deleteNotificationChannel(CHANNEL_TEXTS)
        }
    }

    /**
     * A new text: "New text from <who>" with the words, one notification per person (a newer text replaces the older
     * one), opening that person's thread. Without [TextContent.number] (the fetch failed) it is generic and opens Messages.
     */
    fun showText(content: TextContent) {
        val title = content.who?.let { context.getString(R.string.notify_text_title, it) } ?: context.getString(R.string.notify_text_title_generic)
        val text = content.words ?: context.getString(R.string.notify_text_text_generic)
        val tag = textTag(content.number ?: content.textId)
        val open = PendingIntent.getActivity(
            context,
            tag.hashCode(),
            NotificationOpens.textIntent(context, content.number),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(context, CHANNEL_TEXTS)
            .setSmallIcon(R.drawable.ic_stat_message)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            // Who texted and what they wrote stay off the lock screen until it is unlocked.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(CHANNEL_TEXTS, R.drawable.ic_stat_message, R.string.notify_text_title_generic))
            .setContentIntent(open)
            .setAutoCancel(true)
        post(tag, ID_TEXT, builder)
    }

    /** The owner opened this person's texts in the app. */
    fun cancelText(number: String) = manager.cancel(textTag(number), ID_TEXT)

    private fun cancelTexts() {
        manager.activeNotifications.filter { it.id == ID_TEXT }.forEach { manager.cancel(it.tag, it.id) }
    }

    fun cancelMessage(callId: String) = manager.cancel(messageTag(callId), ID_MESSAGE)

    fun cancelHold(bookingId: String) = manager.cancel(holdTag(bookingId), ID_HOLD)

    /** Signed out: nothing about the account stays on screen. */
    fun cancelAll() {
        manager.activeNotifications
            .filter { it.id == ID_MESSAGE || it.id == ID_HOLD || it.id == ID_TEXT }
            .forEach { manager.cancel(it.tag, it.id) }
    }

    private fun holdText(content: HoldContent): String {
        if (content.guest == null && content.startsAt == null && content.reason == null) return context.getString(R.string.notify_hold_text_generic)
        val time = MeetingText.fullWhen(content.startsAt, ZoneId.systemDefault(), Locale.getDefault()) ?: context.getString(R.string.notify_hold_text_no_time)
        return listOfNotNull(time, content.reason).joinToString(" · ")
    }

    private fun outcomeText(outcome: HoldOutcome): String = when (outcome) {
        HoldOutcome.Confirming -> context.getString(R.string.notify_hold_confirming)
        HoldOutcome.Confirmed -> context.getString(R.string.notify_hold_confirmed)
        is HoldOutcome.AlreadyDecided -> outcome.message ?: context.getString(R.string.notify_hold_already_decided)
        HoldOutcome.SignedOut -> context.getString(R.string.notify_hold_signed_out)
        is HoldOutcome.Failed -> when {
            outcome.offline -> context.getString(R.string.notify_hold_failed_offline)
            else -> outcome.message ?: context.getString(R.string.notify_hold_failed)
        }
    }

    private fun confirmIntent(content: HoldContent): PendingIntent = PendingIntent.getBroadcast(
        context,
        holdTag(content.bookingId).hashCode(),
        HoldActionReceiver.confirmIntent(context, content),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun publicVersion(channel: String, icon: Int, title: Int) = NotificationCompat.Builder(context, channel)
        .setSmallIcon(icon)
        .setContentTitle(context.getString(title))
        .build()

    private fun post(tag: String, id: Int, builder: NotificationCompat.Builder) {
        if (!canNotify()) return
        @Suppress("MissingPermission") // Checked by canNotify().
        manager.notify(tag, id, builder.build())
    }

    companion object {
        const val CHANNEL_MESSAGES = "messages_v1"
        const val CHANNEL_MEETINGS = "meetings_v1"
        const val ID_MESSAGE = 3001
        const val ID_HOLD = 3002
        const val CHANNEL_TEXTS = "texts_v1"
        const val ID_TEXT = 3003

        fun messageTag(callId: String) = "message:$callId"
        fun textTag(numberOrId: String) = "text:$numberOrId"
        fun holdTag(bookingId: String) = "hold:$bookingId"
    }
}
