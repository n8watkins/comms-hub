package dev.n8builds.commshub.ui.blocked

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.BlockListApi
import dev.n8builds.commshub.data.BlockedNumber
import dev.n8builds.commshub.data.BlockedNumbersApi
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

class BlockedNumbersControllerTest {

    private val a = BlockedNumber("+15555550101", "Robocaller", "2026-03-02T10:00:00Z", null, 2)
    private val b = BlockedNumber("+15555550102", null, "2026-03-01T10:00:00Z", null, 0)

    private class FakeList(var next: HubResult<List<BlockedNumber>>) : BlockedNumbersApi {
        var calls = 0
        override suspend fun list(session: AppSession): HubResult<List<BlockedNumber>> {
            calls++
            return next
        }
    }

    private class FakeBlock : BlockListApi {
        val unblocked = mutableListOf<String>()
        var next: HubResult<Unit> = HubResult.Ok(Unit)
        var gate: CompletableDeferred<Unit>? = null
        override suspend fun block(session: AppSession, number: String): HubResult<Unit> = error("never blocks")
        override suspend fun unblock(session: AppSession, number: String): HubResult<Unit> {
            unblocked += number
            gate?.await()
            return next
        }
    }

    private val list = FakeList(HubResult.Ok(listOf(a, b)))
    private val block = FakeBlock()
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun controller() = BlockedNumbersController(CoroutineScope(Dispatchers.Unconfined + job), list, block, { session }, { revoked++ })

    @Test
    fun `loads the list the server has`() {
        val c = controller()
        assertEquals(BlockedPhase.LOADING, c.state.value.phase)
        c.load()
        assertEquals(BlockedPhase.LOADED, c.state.value.phase)
        assertEquals(listOf(a, b), c.state.value.items)
    }

    @Test
    fun `an empty answer is a loaded empty list`() {
        list.next = HubResult.Ok(emptyList())
        val c = controller()
        c.load()
        assertEquals(BlockedPhase.LOADED, c.state.value.phase)
        assertTrue(c.state.value.items.isEmpty())
    }

    @Test
    fun `a failed first load says why and a retry can succeed`() {
        list.next = HubResult.Failed(HubError.NoNetwork)
        val c = controller()
        c.load()
        assertEquals(BlockedPhase.FAILED, c.state.value.phase)
        assertEquals(HubError.NoNetwork, c.state.value.error)
        list.next = HubResult.Ok(listOf(a))
        c.load()
        assertEquals(BlockedPhase.LOADED, c.state.value.phase)
        assertNull(c.state.value.error)
    }

    @Test
    fun `a number leaves the list only after the server accepted the unblock`() {
        val c = controller()
        c.load()
        block.gate = CompletableDeferred()
        c.unblock(a.number)
        assertEquals(listOf(a, b), c.state.value.items)
        assertEquals(setOf(a.number), c.state.value.busy)
        c.unblock(a.number)
        assertEquals("a second tap is ignored", 1, block.unblocked.size)
        block.gate!!.complete(Unit)
        assertEquals(listOf(b), c.state.value.items)
        assertTrue(c.state.value.busy.isEmpty())
    }

    @Test
    fun `a refused unblock keeps the number and says why`() {
        val c = controller()
        c.load()
        block.next = HubResult.Failed(HubError.Unreachable)
        c.unblock(a.number)
        assertEquals(listOf(a, b), c.state.value.items)
        assertEquals(HubError.Unreachable, c.state.value.error)
        assertTrue(c.state.value.busy.isEmpty())
    }

    @Test
    fun `a failed refresh keeps the list on screen`() {
        val c = controller()
        c.load()
        list.next = HubResult.Failed(HubError.Unreachable)
        c.load()
        assertEquals(BlockedPhase.LOADED, c.state.value.phase)
        assertEquals(listOf(a, b), c.state.value.items)
        assertEquals(HubError.Unreachable, c.state.value.error)
    }

    @Test
    fun `a revoked session signs out and nothing is asked without a session`() {
        list.next = HubResult.Failed(HubError.SessionRevoked)
        controller().load()
        assertEquals(1, revoked)
        session = null
        val c = controller()
        c.load()
        c.unblock(a.number)
        assertEquals(1, list.calls)
        assertTrue(block.unblocked.isEmpty())
    }
}
