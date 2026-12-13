package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingChange
import dev.n8builds.commshub.data.MeetingChangesApi
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.data.MeetingsApi
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.history.ListLoad
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MeetingsLoaderTest {

    private class FakeApi : MeetingsApi {
        var requests = 0
        val answers = ArrayDeque<HubResult<List<Meeting>>>()
        override suspend fun upcoming(session: AppSession): HubResult<List<Meeting>> {
            requests++
            return answers.removeFirst()
        }

        val decisions = ArrayDeque<HubResult<Meeting>>()
        val decided = mutableListOf<String>()
        override suspend fun confirm(session: AppSession, id: String): HubResult<Meeting> {
            decided += "confirm:$id"
            return decisions.removeFirst()
        }

        override suspend fun decline(session: AppSession, id: String): HubResult<Meeting> {
            decided += "decline:$id"
            return decisions.removeFirst()
        }
    }

    private class FakeChanges : MeetingChangesApi {
        val answers = ArrayDeque<HubResult<MeetingChange>>()
        val sent = mutableListOf<String>()
        override suspend fun cancel(session: AppSession, id: String): HubResult<MeetingChange> {
            sent += "cancel:$id"
            return answers.removeFirst()
        }

        override suspend fun reschedule(session: AppSession, id: String, startsAt: String): HubResult<MeetingChange> {
            sent += "reschedule:$id:$startsAt"
            return answers.removeFirst()
        }
    }

    private fun meeting(id: String, status: MeetingStatus = MeetingStatus.CONFIRMED) = Meeting(id, status, MeetingKind.CALL, "2026-12-11T15:00:00Z", null, "Alex Example", null, null, null)

    private val api = FakeApi()
    private val changes = FakeChanges()
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun loader() = MeetingsLoader(CoroutineScope(Dispatchers.Unconfined + job), api, changes, { session }, { revoked++ })

    @Test
    fun `refresh loads the meetings`() {
        api.answers += HubResult.Ok(listOf(meeting("a"), meeting("b")))
        val loader = loader()
        loader.refresh()
        assertEquals(listOf("a", "b"), loader.state.value.items.map { it.id })
        assertEquals(ListLoad.IDLE, loader.state.value.load)
        assertEquals(MeetingsMode.Content, MeetingsReducer.mode(loader.state.value))
    }

    @Test
    fun `no meetings is an empty list, not a loading one`() {
        api.answers += HubResult.Ok(emptyList())
        val loader = loader()
        assertEquals(MeetingsMode.Loading, MeetingsReducer.mode(loader.state.value))
        loader.refresh()
        assertEquals(MeetingsMode.Empty, MeetingsReducer.mode(loader.state.value))
    }

    @Test
    fun `the first load is the initial one and a later one is a refresh`() {
        assertEquals(ListLoad.INITIAL, MeetingsReducer.refreshStarted(MeetingsState()).load)
        assertEquals(ListLoad.REFRESHING, MeetingsReducer.refreshStarted(MeetingsReducer.refreshed(MeetingsState(), listOf(meeting("a")))).load)
    }

    @Test
    fun `a failed refresh keeps the meetings already shown`() {
        api.answers += HubResult.Ok(listOf(meeting("a")))
        api.answers += HubResult.Failed(HubError.NoNetwork)
        val loader = loader()
        loader.refresh()
        loader.refresh()
        assertEquals(listOf("a"), loader.state.value.items.map { it.id })
        assertEquals(HubError.NoNetwork, loader.state.value.error)
        assertEquals(MeetingsMode.Content, MeetingsReducer.mode(loader.state.value))
    }

    @Test
    fun `a failure with nothing shown is the error screen`() {
        api.answers += HubResult.Failed(HubError.Unreachable)
        val loader = loader()
        loader.refresh()
        assertEquals(MeetingsMode.Failed(HubError.Unreachable), MeetingsReducer.mode(loader.state.value))
    }

    @Test
    fun `a revoked session is reported`() {
        api.answers += HubResult.Failed(HubError.SessionRevoked)
        loader().refresh()
        assertEquals(1, revoked)
    }

    @Test
    fun `no session means no request`() {
        session = null
        loader().refresh()
        assertEquals(0, api.requests)
        assertTrue(api.answers.isEmpty())
    }

    private fun loaded(vararg meetings: Meeting): MeetingsLoader {
        api.answers += HubResult.Ok(meetings.toList())
        return loader().also { it.refresh() }
    }

    @Test
    fun `holds and confirmed meetings are told apart`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING), meeting("c"))
        assertEquals(listOf("h"), loader.state.value.holds.map { it.id })
        assertEquals(listOf("c"), loader.state.value.upcoming.map { it.id })
    }

    @Test
    fun `confirming a hold turns it into a confirmed meeting in place`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING), meeting("c"))
        api.decisions += HubResult.Ok(meeting("h"))
        loader.decide("h", Decision.CONFIRM)
        assertEquals(listOf("confirm:h"), api.decided)
        assertTrue(loader.state.value.holds.isEmpty())
        assertEquals(listOf("h", "c"), loader.state.value.upcoming.map { it.id })
        assertTrue(loader.state.value.deciding.isEmpty())
    }

    @Test
    fun `declining a hold removes it`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING), meeting("c"))
        api.decisions += HubResult.Ok(meeting("h", MeetingStatus.OTHER))
        loader.decide("h", Decision.DECLINE)
        assertEquals(listOf("decline:h"), api.decided)
        assertEquals(listOf("c"), loader.state.value.items.map { it.id })
    }

    @Test
    fun `a refused decision leaves the hold and says why`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING))
        val refusal = HubError.Refused("google_refused", "Google did not accept the confirmation.")
        api.decisions += HubResult.Failed(refusal)
        loader.decide("h", Decision.CONFIRM)
        assertEquals(listOf("h"), loader.state.value.holds.map { it.id })
        assertEquals(DecisionFailure("h", Decision.CONFIRM, refusal), loader.state.value.failure)
        assertTrue(loader.state.value.deciding.isEmpty())
    }

    @Test
    fun `a hold decided elsewhere refreshes the list`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING))
        api.decisions += HubResult.Failed(HubError.Refused("already_decided", "It was already declined."))
        api.answers += HubResult.Ok(emptyList())
        loader.decide("h", Decision.CONFIRM)
        assertEquals(2, api.requests)
        assertTrue(loader.state.value.items.isEmpty())
    }

    @Test
    fun `a new decision clears the earlier failure`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING))
        api.decisions += HubResult.Failed(HubError.Unreachable)
        loader.decide("h", Decision.CONFIRM)
        assertEquals(HubError.Unreachable, loader.state.value.failure?.error)
        api.decisions += HubResult.Ok(meeting("h"))
        loader.decide("h", Decision.CONFIRM)
        assertEquals(null, loader.state.value.failure)
    }

    @Test
    fun `a revoked session while deciding is reported`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING))
        api.decisions += HubResult.Failed(HubError.SessionRevoked)
        loader.decide("h", Decision.DECLINE)
        assertEquals(1, revoked)
    }

    @Test
    fun `deciding with no session asks nothing`() {
        val loader = loaded(meeting("h", MeetingStatus.PENDING))
        session = null
        loader.decide("h", Decision.CONFIRM)
        assertTrue(api.decided.isEmpty())
    }

    // -- Cancel and reschedule a confirmed meeting ---------------------------------------------------------------

    private fun at(id: String, start: String, status: MeetingStatus = MeetingStatus.CONFIRMED) =
        meeting(id, status).copy(startsAt = start, endsAt = null, callerNumber = "+15555550101")

    @Test
    fun `a cancelled meeting leaves the list only once the server accepted it, with the notice`() {
        val loader = loaded(meeting("a"), meeting("b"))
        changes.answers += HubResult.Ok(MeetingChange(meeting("a", MeetingStatus.OTHER), "The caller is not told automatically. Call them back to let them know."))
        api.answers += HubResult.Ok(listOf(meeting("b")))
        loader.cancel("a")
        assertEquals(listOf("cancel:a"), changes.sent)
        assertEquals(listOf("b"), loader.state.value.items.map { it.id })
        assertTrue(loader.state.value.changing.isEmpty())
        val notice = loader.state.value.notice!!
        assertEquals(ChangeKind.CANCEL, notice.kind)
        assertEquals("The caller is not told automatically. Call them back to let them know.", notice.text)
    }

    @Test
    fun `a refused cancel leaves the meeting where it was and says why`() {
        val loader = loaded(meeting("a"))
        val refusal = HubError.Refused("google_refused", "Google did not accept the change, so the meeting is not cancelled. Try again in a minute.")
        changes.answers += HubResult.Failed(refusal)
        loader.cancel("a")
        assertEquals(listOf("a"), loader.state.value.items.map { it.id })
        assertEquals(ChangeFailure("a", ChangeKind.CANCEL, refusal), loader.state.value.changeFailure)
        assertEquals(null, loader.state.value.notice)
        assertTrue(loader.state.value.changing.isEmpty())
        // A Google refusal means nothing changed on the server, so the list is not asked again.
        assertEquals(1, api.requests)
    }

    @Test
    fun `a moved meeting takes the server's time, not the one asked for, and sorts into place`() {
        val loader = loaded(at("a", "2026-12-11T15:00:00Z"), at("b", "2026-12-12T15:00:00Z"))
        val answered = at("a", "2026-12-13T09:00:00Z")
        changes.answers += HubResult.Ok(MeetingChange(answered, null))
        api.answers += HubResult.Ok(listOf(at("b", "2026-12-12T15:00:00Z"), answered))
        loader.reschedule("a", java.time.Instant.parse("2026-12-13T10:00:00Z"))
        assertEquals(listOf("reschedule:a:2026-12-13T10:00:00Z"), changes.sent)
        assertEquals(listOf("b", "a"), loader.state.value.items.map { it.id })
        assertEquals("2026-12-13T09:00:00Z", loader.state.value.items.first { it.id == "a" }.startsAt)
        assertEquals(ChangeKind.RESCHEDULE, loader.state.value.notice?.kind)
        // No sentence from the server: the screen supplies the standard one.
        assertEquals(null, loader.state.value.notice?.text)
    }

    @Test
    fun `a clash keeps the old time and says so without asking the list again`() {
        val loader = loaded(at("a", "2026-12-11T15:00:00Z"))
        val clash = HubError.Refused("time_taken", "Another meeting or hold is already at that time. Pick another time. Nothing was changed.")
        changes.answers += HubResult.Failed(clash)
        loader.reschedule("a", java.time.Instant.parse("2026-12-11T16:00:00Z"))
        assertEquals("2026-12-11T15:00:00Z", loader.state.value.items.single().startsAt)
        assertEquals(clash, loader.state.value.changeFailure?.error)
        assertEquals(1, api.requests)
    }

    @Test
    fun `a meeting changed elsewhere meanwhile refreshes the list`() {
        val loader = loaded(meeting("a"))
        changes.answers += HubResult.Failed(HubError.Refused("not_confirmed", "Only a confirmed meeting can be changed."))
        api.answers += HubResult.Ok(emptyList())
        loader.cancel("a")
        assertEquals(2, api.requests)
        assertTrue(loader.state.value.items.isEmpty())
    }

    @Test
    fun `an answer that cannot be read is a failure and the meeting stays, then the list is asked again`() {
        val loader = loaded(meeting("a"))
        changes.answers += HubResult.Failed(HubError.Unreachable)
        api.answers += HubResult.Ok(listOf(meeting("a")))
        loader.cancel("a")
        assertEquals(listOf("a"), loader.state.value.items.map { it.id })
        assertEquals(HubError.Unreachable, loader.state.value.changeFailure?.error)
        assertEquals(2, api.requests)
    }

    @Test
    fun `no network is a failure that does not ask again`() {
        val loader = loaded(meeting("a"))
        changes.answers += HubResult.Failed(HubError.NoNetwork)
        loader.cancel("a")
        assertEquals(1, api.requests)
        assertEquals(HubError.NoNetwork, loader.state.value.changeFailure?.error)
    }

    @Test
    fun `a new change clears the earlier failure and the notice can be dismissed`() {
        val loader = loaded(meeting("a"), meeting("b"))
        changes.answers += HubResult.Failed(HubError.NoNetwork)
        loader.cancel("a")
        changes.answers += HubResult.Ok(MeetingChange(meeting("b", MeetingStatus.OTHER), null))
        api.answers += HubResult.Ok(listOf(meeting("a")))
        loader.cancel("b")
        assertEquals(null, loader.state.value.changeFailure)
        assertTrue(loader.state.value.notice != null)
        loader.dismissNotice()
        assertEquals(null, loader.state.value.notice)
    }

    @Test
    fun `a revoked session while changing is reported, and no session sends nothing`() {
        val loader = loaded(meeting("a"))
        changes.answers += HubResult.Failed(HubError.SessionRevoked)
        loader.cancel("a")
        assertEquals(1, revoked)
        session = null
        loader.cancel("a")
        loader.reschedule("a", java.time.Instant.parse("2026-12-13T10:00:00Z"))
        assertEquals(1, changes.sent.size)
    }

    @Test
    fun `a stale answer is recognized by its code`() {
        val stale = listOf("already_decided", "no_booking", "not_confirmed", "meeting_over", "changed_meanwhile", "event_missing")
        for (code in stale) assertTrue(code, MeetingsReducer.staleAfter(HubError.Refused(code, "x")))
        for (code in listOf("time_taken", "time_in_past", "google_refused", "bad_time")) assertTrue(code, !MeetingsReducer.staleAfter(HubError.Refused(code, "x")))
        assertTrue(MeetingsReducer.staleAfter(HubError.Unreachable))
        assertTrue(!MeetingsReducer.staleAfter(HubError.NoNetwork))
    }
}
