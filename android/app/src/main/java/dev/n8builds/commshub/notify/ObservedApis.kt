package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallHistoryApi
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingsApi
import dev.n8builds.commshub.hub.HubResult

/**
 * The call history routes, telling [onRead] after the server accepted that the owner opened a call, wherever in the
 * app he opened it. That is where the message's notification goes away and the badges are asked again.
 */
class ReadObservingCallHistoryApi(
    private val delegate: CallHistoryApi,
    private val onRead: (callId: String) -> Unit,
) : CallHistoryApi by delegate {
    override suspend fun markSeen(session: AppSession, id: String): HubResult<Unit> =
        delegate.markSeen(session, id).also { if (it is HubResult.Ok) onRead(id) }
}

/**
 * The bookings routes, telling [onDecided] after the server answered a confirm or decline (accepted or not: a refusal
 * such as "already declined" also means the list and the badge are stale).
 */
class DecisionObservingMeetingsApi(
    private val delegate: MeetingsApi,
    private val onDecided: (bookingId: String, result: HubResult<Meeting>) -> Unit,
) : MeetingsApi by delegate {
    override suspend fun confirm(session: AppSession, id: String): HubResult<Meeting> =
        delegate.confirm(session, id).also { onDecided(id, it) }

    override suspend fun decline(session: AppSession, id: String): HubResult<Meeting> =
        delegate.decline(session, id).also { onDecided(id, it) }
}
