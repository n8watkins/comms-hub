package dev.n8builds.commshub.ui.people

import dev.n8builds.commshub.data.FakeTextingApi
import dev.n8builds.commshub.data.HistoryItem
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextStatus
import dev.n8builds.commshub.data.TextingFixtures
import dev.n8builds.commshub.data.TextingFixtures.ALEX
import dev.n8builds.commshub.data.TextingFixtures.call
import dev.n8builds.commshub.data.TextingFixtures.page
import dev.n8builds.commshub.data.TextingFixtures.text
import dev.n8builds.commshub.data.TextingFixtures.textId
import dev.n8builds.commshub.data.TextingFixtures.textItem
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.texts.OutgoingText
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

/** The person history's merging and paging, and the controller's hiding rules. */
class PersonFeedTest {

    private val zone = ZoneOffset.UTC
    private val now = Instant.parse("2026-12-13T20:00:00Z")

    private val t1 = textItem(text(textId(1), words = "Hi, is Tuesday still good?", at = "2026-12-13T18:04:00Z"))
    private val t2 = textItem(text(textId(2), TextDirection.OUTGOING, "Yes, 10 works.", TextStatus.DELIVERED, at = "2026-12-13T18:06:00Z"))
    private val c1 = call("c-1", "2026-12-12T16:30:00Z")
    private val c2 = call("c-2", "2026-12-10T09:00:00Z")
    private val c3 = call("c-3", "2026-12-09T09:00:00Z")

    @Test
    fun `older pages add below, without repeats`() {
        val first = PersonFeed.first(page(listOf(t2, t1, c1), next = "p2"))
        assertTrue(PersonFeed.canLoadOlder(first))
        val more = PersonFeed.older(first, page(listOf(c1, c2), next = null))
        assertEquals(listOf(t2, t1, c1, c2).map { it.key }, more.items.map { it.key })
        assertNull(more.nextCursor)
        assertFalse(PersonFeed.canLoadOlder(more))
    }

    @Test
    fun `a refresh that reaches into what is loaded keeps the older items and the place`() {
        val loaded = PersonFeed.older(PersonFeed.first(page(listOf(t1, c1), next = "p2")), page(listOf(c2, c3), next = "p3"))
        val newText = textItem(text(textId(3), at = "2026-12-13T19:00:00Z"))
        val refreshed = PersonFeed.newest(loaded, page(listOf(newText, t1), next = "p2b"))
        assertEquals(listOf(newText, t1, c1, c2, c3).map { it.key }, refreshed.items.map { it.key })
        // The cursor of the oldest loaded page stays: older pages continue from there.
        assertEquals("p3", refreshed.nextCursor)
    }

    @Test
    fun `a refresh with more new than a page holds starts again`() {
        val loaded = PersonFeed.first(page(listOf(t1, c1), next = "p2"))
        val newer = (12 downTo 10).map { textItem(text(textId(it), at = "2026-12-13T19:$it:00Z")) }
        val refreshed = PersonFeed.newest(loaded, page(newer, next = "q2"))
        assertEquals(newer.map { it.key }, refreshed.items.map { it.key })
        assertEquals("q2", refreshed.nextCursor)
    }

    @Test
    fun `a refresh that is the whole history replaces it`() {
        val loaded = PersonFeed.first(page(listOf(t1, c1), next = null))
        val refreshed = PersonFeed.newest(loaded, page(listOf(t2, t1, c1), next = null))
        assertEquals(listOf(t2, t1, c1).map { it.key }, refreshed.items.map { it.key })
    }

    @Test
    fun `the thread groups by day, newest first, with the heading above each day`() {
        val state = PersonFeed.first(page(listOf(t2, t1, c1, c2), next = null))
        val entries = PersonFeed.entries(state, emptyList(), now, zone)
        assertEquals(
            listOf("text:${textId(2)}", "text:${textId(1)}", "day:2026-12-13", "call:c-1", "day:2026-12-12", "call:c-2", "day:2026-12-10"),
            entries.map { it.key },
        )
        assertEquals(DayKind.TODAY, (entries[2] as FeedEntry.Day).kind)
        assertEquals(DayKind.YESTERDAY, (entries[4] as FeedEntry.Day).kind)
    }

    @Test
    fun `the oldest day waits for its heading while older pages remain`() {
        val state = PersonFeed.first(page(listOf(t1, c1), next = "p2"))
        val keys = PersonFeed.entries(state, emptyList(), now, zone).map { it.key }
        assertEquals(listOf("text:${textId(1)}", "day:2026-12-13", "call:c-1"), keys)
    }

    @Test
    fun `texts on their way come first and show once`() {
        val state = PersonFeed.first(page(listOf(t2, t1), next = null))
        val pending = OutgoingText("l1", ALEX, "On my way", "k1", "2026-12-13T19:30:00Z")
        val landed = OutgoingText("l2", ALEX, "Yes, 10 works.", "k2", "2026-12-13T18:06:00Z", sent = (t2 as HistoryItem.Text).text)
        val keys = PersonFeed.entries(state, listOf(landed, pending), now, zone).map { it.key }
        assertEquals(listOf("out:l1", "text:${textId(2)}", "text:${textId(1)}", "day:2026-12-13"), keys)
    }

    @Test
    fun `texts whose status may still move are polled`() {
        val queued = textItem(text(textId(5), TextDirection.OUTGOING, "Hi", TextStatus.QUEUED, at = "2026-12-13T19:00:00Z"))
        val state = PersonFeed.first(page(listOf(queued, t2, t1), next = null))
        assertEquals(setOf(textId(5)), PersonFeed.unsettled(state, emptyList()))
        val delivered = PersonFeed.first(page(listOf(t2, t1), next = null))
        assertTrue(PersonFeed.unsettled(delivered, emptyList()).isEmpty())
    }

    @Test
    fun `unread means an incoming text not opened`() {
        assertTrue(PersonFeed.hasUnread(PersonFeed.first(page(listOf(t1)))))
        assertFalse(PersonFeed.hasUnread(PersonFeed.first(page(listOf(t2, c1)))))
    }

    @Test
    fun `entries keep the server's day for a call`() {
        val state = PersonFeed.first(page(listOf(c1), next = null))
        assertEquals(LocalDate.parse("2026-12-12"), (PersonFeed.entries(state, emptyList(), now, zone).last() as FeedEntry.Day).date)
    }

    // The controller.

    private val api = FakeTextingApi()
    private var unavailable = 0
    private var revoked = 0
    private val read = mutableListOf<String>()

    private fun controller(scope: kotlinx.coroutines.CoroutineScope) =
        PersonController(scope, api, ALEX, { TEST_SESSION }, { revoked++ }, { unavailable++ }, { read += it })

    @Test
    fun `a server without the person history closes it quietly`() = runTest {
        api.history = { HubResult.Failed(HubError.Refused("not_found", "No such route.")) }
        val c = controller(this)
        c.start()
        advanceUntilIdle()
        assertEquals(1, unavailable)
    }

    @Test
    fun `a first page that failed shows the failure, a retry clears it`() = runTest {
        api.history = { HubResult.Failed(HubError.NoNetwork) }
        val c = controller(this)
        c.start()
        advanceUntilIdle()
        assertEquals(HubError.NoNetwork, c.state.value.error)
        assertEquals(0, unavailable)
        api.history = { HubResult.Ok(page(listOf(t1))) }
        c.start()
        assertNull(c.state.value.error)
        advanceUntilIdle()
        assertEquals(listOf(t1.key), c.state.value.items.map { it.key })
    }

    @Test
    fun `a failed refresh keeps what is shown`() = runTest {
        api.history = { HubResult.Ok(page(listOf(t1))) }
        val c = controller(this)
        c.start()
        advanceUntilIdle()
        api.history = { HubResult.Failed(HubError.Unreachable) }
        c.refresh()
        advanceUntilIdle()
        assertEquals(listOf(t1.key), c.state.value.items.map { it.key })
        assertNull(c.state.value.error)
    }

    @Test
    fun `older pages load with the cursor, and a failure can be retried`() = runTest {
        api.history = { cursor -> if (cursor == null) HubResult.Ok(page(listOf(t1), next = "p2")) else HubResult.Failed(HubError.NoNetwork) }
        val c = controller(this)
        c.start()
        advanceUntilIdle()
        c.loadOlder()
        advanceUntilIdle()
        assertTrue(c.state.value.olderFailed)
        api.history = { HubResult.Ok(page(listOf(c1), next = null)) }
        c.loadOlder()
        advanceUntilIdle()
        assertEquals(listOf(null, "p2", "p2"), api.historyCursors)
        assertEquals(listOf(t1.key, c1.key), c.state.value.items.map { it.key })
    }

    @Test
    fun `texts are marked read once, only while texting is on`() = runTest {
        api.history = { HubResult.Ok(page(listOf(t1), texting = false)) }
        val off = controller(this)
        off.start()
        advanceUntilIdle()
        off.markRead()
        advanceUntilIdle()
        assertEquals(0, api.reads)

        api.history = { HubResult.Ok(page(listOf(t1))) }
        val on = controller(this)
        on.start()
        advanceUntilIdle()
        on.markRead()
        on.markRead()
        advanceUntilIdle()
        assertEquals(1, api.reads)
        assertEquals(listOf(ALEX), read)
        assertFalse(PersonFeed.hasUnread(on.state.value))
    }

    @Test
    fun `a revoked session signs out`() = runTest {
        api.history = { HubResult.Failed(HubError.SessionRevoked) }
        controller(this).start()
        advanceUntilIdle()
        assertEquals(1, revoked)
    }
}
