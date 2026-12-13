package dev.n8builds.commshub.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult

/**
 * Confirm on a meeting-hold notification. The tap reaches this receiver, which hands the work to [HoldConfirmWorker]
 * (expedited WorkManager work), so the request to the server finishes even when the app is closed. Decline is not
 * here: it opens the app on the hold and asks first.
 */
class HoldActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_CONFIRM) return
        val content = contentOf(intent) ?: return
        val graph = (context.applicationContext as CommsHubApp).graph
        graph.hubNotifications.showHold(content, HoldOutcome.Confirming)
        val request = OneTimeWorkRequestBuilder<HoldConfirmWorker>()
            .setInputData(dataOf(content))
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        // A second tap on the same hold while the first is on its way changes nothing.
        WorkManager.getInstance(context).enqueueUniqueWork("confirm-hold-${content.bookingId}", ExistingWorkPolicy.KEEP, request)
    }

    companion object {
        const val ACTION_CONFIRM = "dev.n8builds.commshub.action.CONFIRM_HOLD"
        private const val KEY_BOOKING = "booking_id"
        private const val KEY_CALL = "call_id"
        private const val KEY_GUEST = "guest"
        private const val KEY_STARTS = "starts_at"
        private const val KEY_REASON = "reason"

        fun confirmIntent(context: Context, content: HoldContent): Intent =
            Intent(context, HoldActionReceiver::class.java)
                .setAction(ACTION_CONFIRM)
                .putExtra(KEY_BOOKING, content.bookingId)
                .putExtra(KEY_CALL, content.callId)
                .putExtra(KEY_GUEST, content.guest)
                .putExtra(KEY_STARTS, content.startsAt)
                .putExtra(KEY_REASON, content.reason)

        private fun contentOf(intent: Intent): HoldContent? = HoldContent(
            bookingId = intent.getStringExtra(KEY_BOOKING)?.takeIf { it.isNotBlank() } ?: return null,
            callId = intent.getStringExtra(KEY_CALL),
            guest = intent.getStringExtra(KEY_GUEST),
            startsAt = intent.getStringExtra(KEY_STARTS),
            reason = intent.getStringExtra(KEY_REASON),
        )

        /** The notification's text travels with the work, so the outcome replaces it in place. It stays on the phone. */
        internal fun dataOf(content: HoldContent): Data = Data.Builder()
            .putString(KEY_BOOKING, content.bookingId)
            .putString(KEY_CALL, content.callId)
            .putString(KEY_GUEST, content.guest)
            .putString(KEY_STARTS, content.startsAt)
            .putString(KEY_REASON, content.reason)
            .build()

        internal fun contentOf(data: Data): HoldContent? = HoldContent(
            bookingId = data.getString(KEY_BOOKING)?.takeIf { it.isNotBlank() } ?: return null,
            callId = data.getString(KEY_CALL),
            guest = data.getString(KEY_GUEST),
            startsAt = data.getString(KEY_STARTS),
            reason = data.getString(KEY_REASON),
        )
    }
}

/** Sends the Confirm (`POST /api/bookings/:id/confirm`) and turns the hold's notification into its outcome. */
class HoldConfirmWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val content = HoldActionReceiver.contentOf(inputData) ?: return Result.failure()
        val graph = (applicationContext as CommsHubApp).graph
        val session = graph.sessionStore.load()
        val outcome = if (session == null) {
            HoldOutcome.SignedOut
        } else {
            val result = graph.meetingsApi.confirm(session, content.bookingId)
            if (result is HubResult.Failed && result.error == HubError.SessionRevoked) graph.sessionRevokedByServer()
            NotificationDecisions.confirmed(result)
        }
        graph.hubNotifications.showHold(content, outcome)
        return Result.success()
    }

    /** Before Android 12 expedited work runs as a short foreground service, which needs a notification of its own. */
    override suspend fun getForegroundInfo(): ForegroundInfo {
        val notification = NotificationCompat.Builder(applicationContext, HubNotifications.CHANNEL_MEETINGS)
            .setSmallIcon(R.drawable.ic_stat_meeting)
            .setContentTitle(applicationContext.getString(R.string.notify_hold_confirming))
            .setSilent(true)
            .build()
        // Only Android 10 and 11 use it (from 12 on, expedited work is a job), and they enforce no service type.
        return ForegroundInfo(ID_FOREGROUND, notification)
    }

    private companion object {
        const val ID_FOREGROUND = 3003
    }
}
