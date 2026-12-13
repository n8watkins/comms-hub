package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.data.TextingErrors
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Turns a Worker push into a notification: fetch who and what over the authenticated API (the push carries ids
 * only), decide with [NotificationDecisions], then post through [post]. A fetch that fails or takes longer than
 * [fetchTimeoutMs] gives a generic notification, never none.
 */
class HubPushHandler(
    private val session: () -> AppSession?,
    private val notificationsAllowed: () -> Boolean,
    private val callDetail: suspend (AppSession, String) -> HubResult<CallDetail>,
    private val upcoming: suspend (AppSession) -> HubResult<List<Meeting>>,
    private val post: Poster,
    private val onSessionRevoked: () -> Unit,
    private val fetchTimeoutMs: Long = FETCH_TIMEOUT_MS,
    /**
     * Whether texting is on. Asked only for a text push; it may ask the server (`GET /api/status`) when the app last
     * heard "off", since a text push means the server switched it on. Nothing texting is fetched while it says false.
     */
    private val textingOn: suspend () -> Boolean = { false },
    private val text: suspend (AppSession, String) -> HubResult<TextMessage> = { _, _ -> HubResult.Failed(HubError.Unreachable) },
    /** The contact's name for a number (from its conversation), or null when it is no contact. */
    private val nameFor: suspend (AppSession, String) -> HubResult<String?> = { _, _ -> HubResult.Ok(null) },
) {
    interface Poster {
        fun message(content: MessageContent)
        fun hold(content: HoldContent)
        fun text(content: TextContent) = Unit
    }

    /** Returns what was decided, for the log and the tests. */
    suspend fun handle(push: HubPush): NotifyDecision<Any> {
        val current = session()
        val allowed = notificationsAllowed()
        // A 401 from the fetch means this phone was signed out elsewhere: nothing is shown.
        var revoked = false
        suspend fun <T> fetch(request: suspend () -> HubResult<T>): T? {
            val result = withTimeoutOrNull(fetchTimeoutMs) { request() } ?: return null
            return when (result) {
                is HubResult.Ok -> result.value
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) {
                        revoked = true
                        onSessionRevoked()
                    }
                    null
                }
            }
        }
        return when (push) {
            is HubPush.Message -> {
                val detail = if (allowed && current != null) fetch { callDetail(current, push.callId) } else null
                NotificationDecisions.message(push, allowed, current != null && !revoked, detail).also { if (it is NotifyDecision.Show) post.message(it.content) }
            }
            is HubPush.MeetingHold -> {
                val holds = if (allowed && current != null) fetch { upcoming(current) } else null
                NotificationDecisions.hold(push, allowed, current != null && !revoked, holds).also { if (it is NotifyDecision.Show) post.hold(it.content) }
            }
            is HubPush.Text -> {
                var on = allowed && current != null && textingOn()
                val message = if (on && current != null) {
                    fetch {
                        text(current, push.textId).also {
                            // Switched off between the push and the fetch: nothing to show.
                            if (it is HubResult.Failed && TextingErrors.isTextingOff(it.error)) on = false
                        }
                    }
                } else {
                    null
                }
                val name = if (message != null && current != null && !revoked) fetch { nameFor(current, message.number) } else null
                // Texting is asked only once notifications are allowed and someone is signed in; the decision checks those first.
                NotificationDecisions.text(push, allowed, current != null && !revoked, on, message, name)
                    .also { if (it is NotifyDecision.Show) post.text(it.content) }
            }
        }
    }

    companion object {
        /** FCM gives a high-priority message about 20 seconds; the server answers well within this. */
        const val FETCH_TIMEOUT_MS = 8_000L
    }
}
