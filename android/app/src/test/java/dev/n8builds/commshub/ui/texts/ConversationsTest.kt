package dev.n8builds.commshub.ui.texts

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.Conversation
import dev.n8builds.commshub.data.ConversationPage
import dev.n8builds.commshub.data.FakeTextingApi
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.data.TextingFixtures.text
import dev.n8builds.commshub.data.TextingFixtures.textId
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.messages.MessageFilter
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The conversations list's paging, and how the Messages tab mixes it with the messages. */
class ConversationsTest {

    private fun convo(n: Int, at: String, unread: Int = 0) =
        Conversation("+1555555010$n", null, null, text(textId(n), number = "+1555555010$n", at = at), unread, optedOut = false, blocked = false)

    private fun message(id: String, at: String, kind: CallKind = CallKind.ASSISTANT) =
        CallItem(id, "+15555550199", "Sam Example", kind, at, 60, AudioStatus.NONE, "Wants a quote.", isSpam = false, seen = true)

    private val a = convo(1, "2026-12-13T18:00:00Z")
    private val b = convo(2, "2026-12-12T18:00:00Z")
    private val c = convo(3, "2026-12-10T18:00:00Z")

    @Test
    fun `more pages add without repeats`() {
        val first = ConversationsReducer.refreshed(ConversationsState(), ConversationPage(listOf(a, b), "p2"))
        val more = ConversationsReducer.more(first.copy(), ConversationPage(listOf(b, c), null))
        assertEquals(listOf(a, b, c).map { it.number }, more.items.map { it.number })
    }

    @Test
    fun `a refresh keeps the older rows the owner scrolled to`() {
        val loaded = ConversationsReducer.more(ConversationsReducer.refreshed(ConversationsState(), ConversationPage(listOf(a, b), "p2")), ConversationPage(listOf(c), "p3"))
        // b got a new text and moved to the top.
        val bNew = convo(2, "2026-12-13T19:00:00Z", unread = 1)
        val refreshed = ConversationsReducer.refreshed(loaded, ConversationPage(listOf(bNew, a), "p2b"))
        assertEquals(listOf(bNew.number, a.number, c.number), refreshed.items.map { it.number })
        assertEquals(1, refreshed.items.first().unread)
        assertEquals("p3", refreshed.nextCursor)
    }

    @Test
    fun `opening a person clears the row's unread mark`() {
        val state = ConversationsState(items = listOf(convo(1, "2026-12-13T18:00:00Z", unread = 2)))
        assertEquals(0, ConversationsReducer.read(state, "+15555550101").items.single().unread)
    }

    @Test
    fun `All mixes messages and texts by time`() {
        val m1 = message("m1", "2026-12-13T19:00:00Z")
        val m2 = message("m2", "2026-12-11T10:00:00Z", CallKind.VOICEMAIL)
        val rows = InboxMerge.rows(listOf(m1, m2), false, listOf(a, b), false, MessageFilter.ALL)
        assertEquals(listOf("call:m1", "texts:${a.number}", "texts:${b.number}", "call:m2"), rows.map { it.key })
    }

    @Test
    fun `while one list has more to load, the other waits at its oldest row`() {
        val m1 = message("m1", "2026-12-13T19:00:00Z")
        // Only one page of messages, ending at the 13th: texts older than that wait for the next page of messages.
        val rows = InboxMerge.rows(listOf(m1), true, listOf(a, b, c), false, MessageFilter.ALL)
        assertEquals(listOf("call:m1"), rows.map { it.key })
        val rows2 = InboxMerge.rows(listOf(m1, message("m0", "2026-12-12T12:00:00Z")), true, listOf(a, b, c), false, MessageFilter.ALL)
        assertEquals(listOf("call:m1", "texts:${a.number}", "texts:${b.number}", "call:m0"), rows2.map { it.key })
    }

    @Test
    fun `the chips filter`() {
        val m1 = message("m1", "2026-12-13T19:00:00Z")
        val vm = message("m2", "2026-12-11T10:00:00Z", CallKind.VOICEMAIL)
        assertEquals(listOf("texts:${a.number}"), InboxMerge.rows(listOf(m1, vm), false, listOf(a), false, MessageFilter.TEXTS).map { it.key })
        assertEquals(listOf("call:m2"), InboxMerge.rows(listOf(m1, vm), false, listOf(a), false, MessageFilter.VOICEMAIL).map { it.key })
    }

    @Test
    fun `the Texts chip is offered only while texting is on`() {
        assertEquals(listOf(MessageFilter.ALL, MessageFilter.RECEPTIONIST, MessageFilter.VOICEMAIL), MessageFilter.chips(texting = false))
        assertEquals(MessageFilter.TEXTS, MessageFilter.chips(texting = true).last())
    }

    @Test
    fun `texting_off from the list hides texting`() = runTest {
        val api = FakeTextingApi()
        api.conversations = { HubResult.Failed(HubError.Refused("texting_off", "Texting is off.")) }
        var off = 0
        val loader = ConversationsLoader(this, api, { TEST_SESSION }, {}, { off++ })
        loader.show()
        advanceUntilIdle()
        assertEquals(1, off)
        assertTrue(loader.state.value.loadedOnce)
    }

    @Test
    fun `the loader pages with the cursor`() = runTest {
        val api = FakeTextingApi()
        val cursors = mutableListOf<String?>()
        api.conversations = { cursor ->
            cursors += cursor
            HubResult.Ok(if (cursor == null) ConversationPage(listOf(a, b), "p2") else ConversationPage(listOf(c), null))
        }
        val loader = ConversationsLoader(this, api, { TEST_SESSION }, {}, {})
        loader.show()
        advanceUntilIdle()
        loader.loadMore()
        advanceUntilIdle()
        assertEquals(listOf(null, "p2"), cursors)
        assertEquals(3, loader.state.value.items.size)
    }
}
