package dev.n8builds.commshub.ui.launch

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import dev.n8builds.commshub.notify.NotificationOpens
import dev.n8builds.commshub.ui.MainActivity

/**
 * The only way into the app that carries a request (call or fill in a number, open a message, a meeting or a
 * person's texts). It is not exported, so only the app itself can start it: in practice through the immutable,
 * explicit PendingIntents on its notifications. It reads the request, hands it to [MainActivity] in the process
 * ([InAppRequests]), opens MainActivity with a plain intent and finishes without drawing anything.
 *
 * It runs in a task of its own that stays out of Recents, so MainActivity's task never holds a request intent that
 * Recents could start again. A relaunch from history and a recreation are ignored for the same reason.
 */
class RequestTrampolineActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (savedInstanceState == null && !fromHistory) {
            requestOf(intent)?.let { InAppRequests.hand(it) }
        }
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
        finish()
    }

    companion object {
        private const val EXTRA_DIAL_NUMBER = "dev.n8builds.commshub.extra.DIAL_NUMBER"
        private const val EXTRA_PLACE_CALL = "dev.n8builds.commshub.extra.PLACE_CALL"

        /**
         * Opens the app with [number] in the keypad, or with [place] calls it at once (with the same checks as the dial
         * pad). Wrap it in an immutable PendingIntent; the activity is not exported, so no other app can send it.
         */
        fun dialIntent(context: Context, number: String, place: Boolean): Intent =
            intent(context)
                .putExtra(EXTRA_DIAL_NUMBER, number)
                .putExtra(EXTRA_PLACE_CALL, place)

        /** A request-free intent to this activity; [NotificationOpens] adds a notification's target to it. */
        fun intent(context: Context): Intent =
            Intent(context, RequestTrampolineActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** The request an intent to this activity carries: a number to dial, else a notification's target. */
        fun requestOf(intent: Intent?): AppRequest? {
            if (intent == null) return null
            intent.getStringExtra(EXTRA_DIAL_NUMBER)?.takeIf { it.isNotBlank() }?.let { number ->
                return AppRequest.Dial(number, intent.getBooleanExtra(EXTRA_PLACE_CALL, false))
            }
            return NotificationOpens.targetOf(intent)?.let { AppRequest.Open(it) }
        }
    }
}
