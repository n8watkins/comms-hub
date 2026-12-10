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
    }

    private fun meeting(id: String) = Meeting(id, MeetingStatus.CONFIRMED, MeetingKind.CALL, "2026-12-11T15:00:00Z", null, "Alex Example", null, null, null)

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
        assertEquals(ListLoad.REFRESHING, MeetingsReducer.refreshStarted(MeetingsReducer.refreshed(listOf(meeting("a")))).load)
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
}
