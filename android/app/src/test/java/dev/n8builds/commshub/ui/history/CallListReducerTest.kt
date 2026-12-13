package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.CallPage
import dev.n8builds.commshub.hub.HubError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallListReducerTest {

    private fun call(id: String, seen: Boolean = true) =
        CallItem(id, "+15555550100", null, CallKind.HUMAN, "2026-01-01T00:00:00Z", null, AudioStatus.NONE, null, false, seen)

    private fun page(vararg ids: String, next: String? = null) = CallPage(ids.map { call(it) }, next)

    @Test
    fun `the first look is loading, then content or empty`() {
        val start = CallListState()
        assertEquals(CallListMode.Loading, CallListReducer.mode(start))
        val loading = CallListReducer.refreshStarted(start)
        assertEquals(ListLoad.INITIAL, loading.load)
        assertEquals(CallListMode.Loading, CallListReducer.mode(loading))
        assertEquals(CallListMode.Empty, CallListReducer.mode(CallListReducer.refreshed(loading, page())))
        assertEquals(CallListMode.Content, CallListReducer.mode(CallListReducer.refreshed(loading, page("a"))))
    }

    @Test
    fun `a failure with nothing to show is an error screen`() {
        val failed = CallListReducer.failed(CallListReducer.refreshStarted(CallListState()), HubError.NoNetwork)
        assertEquals(CallListMode.Failed(HubError.NoNetwork), CallListReducer.mode(failed))
        assertEquals(ListLoad.IDLE, failed.load)
    }

    @Test
    fun `the saved copy shows while loading and an error keeps it on screen`() {
        val saved = CallListReducer.saved(CallListState(), listOf(call("a")))
        assertTrue(saved.showingSaved)
        assertEquals(CallListMode.Content, CallListReducer.mode(saved))
        val failed = CallListReducer.failed(CallListReducer.refreshStarted(saved), HubError.NoNetwork)
        assertEquals(CallListMode.Content, CallListReducer.mode(failed))
        assertEquals(HubError.NoNetwork, failed.error)
        assertTrue(failed.showingSaved)
        assertFalse(CallListReducer.canLoadMore(failed.copy(nextCursor = "x")))
    }

    @Test
    fun `the server list replaces the saved copy`() {
        val saved = CallListReducer.saved(CallListState(), listOf(call("old")))
        val fresh = CallListReducer.refreshed(CallListReducer.refreshStarted(saved), page("new", next = "n1"))
        assertEquals(listOf("new"), fresh.items.map { it.id })
        assertFalse(fresh.showingSaved)
        assertNull(fresh.error)
        assertEquals("n1", fresh.nextCursor)
    }

    @Test
    fun `a saved copy never replaces what the server gave`() {
        val fresh = CallListReducer.refreshed(CallListState(), page("new"))
        assertEquals(fresh, CallListReducer.saved(fresh, listOf(call("old"))))
    }

    @Test
    fun `refreshing while one is running changes nothing`() {
        val running = CallListReducer.refreshStarted(CallListState())
        assertEquals(running, CallListReducer.refreshStarted(running))
    }

    @Test
    fun `pull to refresh keeps the list and marks it refreshing`() {
        val loaded = CallListReducer.refreshed(CallListState(), page("a"))
        val refreshing = CallListReducer.refreshStarted(loaded)
        assertEquals(ListLoad.REFRESHING, refreshing.load)
        assertEquals(listOf("a"), refreshing.items.map { it.id })
    }

    @Test
    fun `more pages append without repeating a call`() {
        val first = CallListReducer.refreshed(CallListState(), page("a", "b", next = "n1"))
        assertTrue(CallListReducer.canLoadMore(first))
        val loading = CallListReducer.moreStarted(first)
        assertEquals(ListLoad.MORE, loading.load)
        assertFalse("not twice at once", CallListReducer.canLoadMore(loading))
        val second = CallListReducer.moreLoaded(loading, page("b", "c", next = null))
        assertEquals(listOf("a", "b", "c"), second.items.map { it.id })
        assertNull(second.nextCursor)
        assertFalse(CallListReducer.canLoadMore(second))
    }

    @Test
    fun `a failed page keeps the list, says so, and can be retried`() {
        val first = CallListReducer.refreshed(CallListState(), page("a", next = "n1"))
        val failed = CallListReducer.failed(CallListReducer.moreStarted(first), HubError.Unreachable)
        assertTrue(failed.moreFailed)
        assertEquals(CallListMode.Content, CallListReducer.mode(failed))
        assertFalse("no automatic retry loop", CallListReducer.canLoadMore(failed))
        val again = CallListReducer.moreStarted(failed)
        assertEquals(ListLoad.MORE, again.load)
        assertNull(again.error)
    }

    @Test
    fun `a failed refresh is not a failed page`() {
        val first = CallListReducer.refreshed(CallListState(), page("a", next = "n1"))
        val failed = CallListReducer.failed(CallListReducer.refreshStarted(first), HubError.NoNetwork)
        assertFalse(failed.moreFailed)
    }

    @Test
    fun `an opened call stops counting as new`() {
        val state = CallListState(items = listOf(call("a", seen = false), call("b", seen = false)))
        val after = CallListReducer.seen(state, "a")
        assertEquals(listOf(true, false), after.items.map { it.seen })
    }

    private fun dated(id: String, day: Int) =
        CallItem(id, "+15555550100", null, CallKind.HUMAN, "2026-01-%02dT00:00:00Z".format(day), null, AudioStatus.NONE, null, false, true)

    @Test
    fun `a background refresh keeps the older pages already loaded and their cursor`() {
        val loaded = CallListState(items = listOf(dated("d5", 5), dated("d4", 4), dated("d3", 3), dated("d2", 2), dated("d1", 1)), nextCursor = "more", loadedOnce = true)
        val first = CallPage(listOf(dated("d6", 6), dated("d5", 5), dated("d4", 4)), "after-d4")
        val next = CallListReducer.refreshedKeepingLoaded(loaded, first)
        assertEquals(listOf("d6", "d5", "d4", "d3", "d2", "d1"), next.items.map { it.id })
        assertEquals("the cursor still continues after the last loaded call", "more", next.nextCursor)
        assertEquals(ListLoad.IDLE, next.load)
    }

    @Test
    fun `a background refresh of a short list or a saved copy replaces it`() {
        val short = CallListState(items = listOf(dated("d2", 2)), nextCursor = null, loadedOnce = true)
        val page = CallPage(listOf(dated("d3", 3), dated("d2", 2)), "n")
        assertEquals(listOf("d3", "d2"), CallListReducer.refreshedKeepingLoaded(short, page).items.map { it.id })
        assertEquals("n", CallListReducer.refreshedKeepingLoaded(short, page).nextCursor)
        val saved = CallListState(items = listOf(dated("d4", 4), dated("d3", 3), dated("d1", 1)), showingSaved = true)
        assertEquals(listOf("d4", "d3"), CallListReducer.refreshedKeepingLoaded(saved, CallPage(listOf(dated("d4", 4), dated("d3", 3)), "n")).items.map { it.id })
    }
}
