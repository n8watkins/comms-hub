package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallHistoryApi
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.CallListCache
import dev.n8builds.commshub.data.CallPage
import dev.n8builds.commshub.data.FakeCipher
import dev.n8builds.commshub.data.MemoryStore
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CallListLoaderTest {

    private class FakeApi : CallHistoryApi {
        val requests = mutableListOf<String?>()
        var answers = ArrayDeque<HubResult<CallPage>>()

        override suspend fun list(session: AppSession, cursor: String?, limit: Int): HubResult<CallPage> {
            requests += cursor
            return answers.removeFirst()
        }

        override suspend fun detail(session: AppSession, id: String): HubResult<CallDetail> = error("not used")
        override suspend fun markSeen(session: AppSession, id: String): HubResult<Unit> = HubResult.Ok(Unit)
    }

    private fun call(id: String, seen: Boolean = true) =
        CallItem(id, "+15555550100", null, CallKind.HUMAN, "2026-01-01T00:00:00Z", null, AudioStatus.NONE, null, false, seen)

    private val api = FakeApi()
    private val cache = CallListCache(FakeCipher(), MemoryStore())
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun loader() = CallListLoader(CoroutineScope(Dispatchers.Unconfined + job), api, cache, { session }, { revoked++ })

    @Test
    fun `start loads the list and keeps a copy for next time`() {
        api.answers += HubResult.Ok(CallPage(listOf(call("a")), null))
        val loader = loader()
        loader.start()
        assertEquals(listOf("a"), loader.state.value.items.map { it.id })
        assertEquals(listOf("a"), cache.load(TEST_SESSION.deviceId)!!.map { it.id })
    }

    @Test
    fun `offline start shows the saved list with the error`() {
        cache.save(TEST_SESSION.deviceId, listOf(call("saved")))
        api.answers += HubResult.Failed(HubError.NoNetwork)
        val loader = loader()
        loader.start()
        val state = loader.state.value
        assertEquals(listOf("saved"), state.items.map { it.id })
        assertEquals(HubError.NoNetwork, state.error)
        assertTrue(state.showingSaved)
        assertEquals("the saved copy survives a failed refresh", listOf("saved"), cache.load(TEST_SESSION.deviceId)!!.map { it.id })
    }

    @Test
    fun `load more asks for the next cursor and appends`() {
        api.answers += HubResult.Ok(CallPage(listOf(call("a")), "n1"))
        api.answers += HubResult.Ok(CallPage(listOf(call("b")), null))
        val loader = loader()
        loader.start()
        loader.loadMore()
        assertEquals(listOf(null, "n1"), api.requests)
        assertEquals(listOf("a", "b"), loader.state.value.items.map { it.id })
        loader.loadMore()
        assertEquals("no cursor, no request", 2, api.requests.size)
    }

    @Test
    fun `a revoked session is reported once and shows the error`() {
        api.answers += HubResult.Failed(HubError.SessionRevoked)
        val loader = loader()
        loader.start()
        assertEquals(1, revoked)
        assertEquals(HubError.SessionRevoked, loader.state.value.error)
    }

    @Test
    fun `no session means no request`() {
        session = null
        val loader = loader()
        loader.start()
        assertTrue(api.requests.isEmpty())
    }

    @Test
    fun `an opened call is marked seen in the list and the copy`() {
        api.answers += HubResult.Ok(CallPage(listOf(call("a", seen = false)), null))
        val loader = loader()
        loader.start()
        loader.markSeen("a")
        assertEquals(true, loader.state.value.items.single().seen)
        assertEquals(true, cache.load(TEST_SESSION.deviceId)!!.single().seen)
    }

    @Test
    fun `showing a tab again refreshes quietly and keeps the pages already loaded`() {
        fun dated(id: String, day: Int) =
            CallItem(id, "+15555550100", null, CallKind.HUMAN, "2026-01-%02dT00:00:00Z".format(day), null, AudioStatus.NONE, null, false, true)
        api.answers += HubResult.Ok(CallPage(listOf(dated("d4", 4), dated("d3", 3)), "n1"))
        api.answers += HubResult.Ok(CallPage(listOf(dated("d2", 2), dated("d1", 1)), null))
        api.answers += HubResult.Ok(CallPage(listOf(dated("d5", 5), dated("d4", 4)), "n1"))
        val loader = loader()
        loader.show()
        loader.loadMore()
        assertEquals(listOf("d4", "d3", "d2", "d1"), loader.state.value.items.map { it.id })
        loader.show()
        assertEquals("the second show asks for the first page only", listOf(null, "n1", null), api.requests)
        assertEquals(listOf("d5", "d4", "d3", "d2", "d1"), loader.state.value.items.map { it.id })
        assertEquals(ListLoad.IDLE, loader.state.value.load)
    }
}
