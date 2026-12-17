package app.commshub.notify

import app.commshub.data.AppSession
import app.commshub.data.CallDetail
import app.commshub.data.CallHistoryApi
import app.commshub.data.CallPage
import app.commshub.data.Meeting
import app.commshub.data.MeetingsApi
import app.commshub.data.TEST_SESSION
import app.commshub.hub.HubError
import app.commshub.hub.HubResult
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** Reading a message or deciding a hold anywhere in the app clears its notification and asks for the badges again. */
class ObservedApisTest {

    @Test
    fun `only a read the server accepted counts`() = runTest {
        var seen: HubResult<Unit> = HubResult.Ok(Unit)
        val reads = mutableListOf<String>()
        val api = ReadObservingCallHistoryApi(object : CallHistoryApi {
            override suspend fun list(session: AppSession, cursor: String?, limit: Int): HubResult<CallPage> = HubResult.Failed(HubError.Unreachable)
            override suspend fun detail(session: AppSession, id: String): HubResult<CallDetail> = HubResult.Failed(HubError.Unreachable)
            override suspend fun markSeen(session: AppSession, id: String): HubResult<Unit> = seen
        }) { reads += it }

        api.markSeen(TEST_SESSION, "call-1")
        seen = HubResult.Failed(HubError.NoNetwork)
        api.markSeen(TEST_SESSION, "call-2")
        api.detail(TEST_SESSION, "call-3")
        assertEquals(listOf("call-1"), reads)
    }

    @Test
    fun `every answer to a decision counts, a refusal too`() = runTest {
        val decided = mutableListOf<String>()
        val api = DecisionObservingMeetingsApi(object : MeetingsApi {
            override suspend fun upcoming(session: AppSession): HubResult<List<Meeting>> = HubResult.Ok(emptyList())
            override suspend fun confirm(session: AppSession, id: String): HubResult<Meeting> = HubResult.Failed(HubError.Refused("already_decided", ""))
            override suspend fun decline(session: AppSession, id: String): HubResult<Meeting> = HubResult.Failed(HubError.NoNetwork)
        }) { id, _ -> decided += id }

        api.upcoming(TEST_SESSION)
        api.confirm(TEST_SESSION, "bk_1")
        api.decline(TEST_SESSION, "bk_2")
        assertEquals(listOf("bk_1", "bk_2"), decided)
    }
}
