package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.Meeting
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

    private fun meeting(id: String, status: MeetingStatus = MeetingStatus.CONFIRMED) = Meeting(id, status, MeetingKind.CALL, "2026-12-11T15:00:00Z", null, "Alex Example", null, null, null)

    private val api = FakeApi()
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun loader() = MeetingsLoader(CoroutineScope(Dispatchers.Unconfined + job), api, { session }, { revoked++ })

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
}
