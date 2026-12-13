package dev.n8builds.commshub.ui.launch

import android.os.SystemClock
import dev.n8builds.commshub.notify.OpenTarget
import java.util.concurrent.atomic.AtomicReference

/** Something the app's own notifications ask [dev.n8builds.commshub.ui.MainActivity] to do when it opens. */
sealed interface AppRequest {
    /** A number to call: with [place] the call starts at once, otherwise the number fills the keypad. */
    data class Dial(val number: String, val place: Boolean) : AppRequest

    /** A notification's screen: a message, a meeting (perhaps with its decline question) or a person's texts. */
    data class Open(val target: OpenTarget) : AppRequest
}

/**
 * Hands one [AppRequest] from [RequestTrampolineActivity] to [dev.n8builds.commshub.ui.MainActivity] inside the
 * process. MainActivity is exported (it is the launcher), so it never reads a request from its intent's extras:
 * any app on the phone could put them there. Only code in this process can fill this holder, and only the
 * trampoline does, which is not exported and is reached only through the app's own immutable PendingIntents.
 *
 * A request is taken once, and only while fresh: one the activity never picked up (it failed to start) is
 * dropped after [FRESH_FOR_MILLIS] instead of acting on a later, unrelated launch.
 */
object InAppRequests {
    const val FRESH_FOR_MILLIS = 10_000L

    private class Held(val request: AppRequest, val at: Long)

    private val held = AtomicReference<Held?>(null)

    fun hand(request: AppRequest, now: Long = SystemClock.elapsedRealtime()) {
        held.set(Held(request, now))
    }

    /** The request waiting for the activity, at most once; null when there is none or it went stale. */
    fun take(now: Long = SystemClock.elapsedRealtime()): AppRequest? {
        val taken = held.getAndSet(null) ?: return null
        val age = now - taken.at
        return taken.request.takeIf { age in 0..FRESH_FOR_MILLIS }
    }
}
