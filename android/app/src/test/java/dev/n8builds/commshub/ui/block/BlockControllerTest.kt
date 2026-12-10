package dev.n8builds.commshub.ui.block

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.BlockListApi
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BlockControllerTest {

    private class FakeApi : BlockListApi {
        val calls = mutableListOf<String>()
        var next: HubResult<Unit> = HubResult.Ok(Unit)
        var gate: CompletableDeferred<Unit>? = null

        override suspend fun block(session: AppSession, number: String): HubResult<Unit> {
            calls += "block $number"
            gate?.await()
            return next
        }

        override suspend fun unblock(session: AppSession, number: String): HubResult<Unit> {
            calls += "unblock $number"
            gate?.await()
            return next
        }
    }

    private val api = FakeApi()
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun controller(initial: Set<String> = emptySet()) =
        BlockController(CoroutineScope(Dispatchers.Unconfined + job), api, { session }, { revoked++ }, initial)

    @Test
    fun `blocks a number the server accepted`() {
        val c = controller()
        c.toggle("+15555550101")
        assertEquals(listOf("block +15555550101"), api.calls)
        assertEquals(setOf("+15555550101"), c.state.value.blocked)
        assertTrue(c.state.value.busy.isEmpty())
    }

    @Test
    fun `unblocks a blocked number`() {
        val c = controller(setOf("+15555550101", "+15555550102"))
        c.toggle("+15555550101")
        assertEquals(listOf("unblock +15555550101"), api.calls)
        assertEquals(setOf("+15555550102"), c.state.value.blocked)
    }

    @Test
    fun `a refused change leaves the number as it was and says why`() {
        api.next = HubResult.Failed(HubError.NoNetwork)
        val c = controller()
        c.toggle("+15555550101")
        assertTrue(c.state.value.blocked.isEmpty())
        assertEquals(HubError.NoNetwork, c.state.value.error)
        assertTrue(c.state.value.busy.isEmpty())
        api.next = HubResult.Ok(Unit)
        c.toggle("+15555550101")
        assertNull("the next try clears the error", c.state.value.error)
        assertEquals(setOf("+15555550101"), c.state.value.blocked)
    }

    @Test
    fun `a number being changed ignores a second tap`() {
        api.gate = CompletableDeferred()
        val c = controller()
        c.toggle("+15555550101")
        c.toggle("+15555550101")
        assertEquals(1, api.calls.size)
        assertEquals(setOf("+15555550101"), c.state.value.busy)
        api.gate!!.complete(Unit)
        assertEquals(setOf("+15555550101"), c.state.value.blocked)
    }

    @Test
    fun `a revoked session signs out and nothing is sent without a session`() {
        api.next = HubResult.Failed(HubError.SessionRevoked)
        controller().toggle("+15555550101")
        assertEquals(1, revoked)
        session = null
        val c = controller()
        c.toggle("+15555550101")
        assertEquals(1, api.calls.size)
        assertTrue(c.state.value.blocked.isEmpty())
    }
}
