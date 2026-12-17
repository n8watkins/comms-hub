package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private fun item(id: String, line: LineInfo?) = CallItem(
    id = id, from = "+15555550101", name = "Alex Example", kind = CallKind.HUMAN, startedAt = "2026-12-14T10:00:00Z",
    durationSecs = null, audio = AudioStatus.NONE, gist = null, isSpam = false, seen = true, line = line,
)

class LineFilterTest {
    private val both = listOf(N8_LINE, TFP_LINE)

    @Test
    fun `a remembered line applies only while it is one of two or more lines`() {
        assertEquals("techforpros", LineFilter.effective(both, "techforpros"))
        assertNull(LineFilter.effective(both, null))
        assertNull("a line that is gone shows everything again", LineFilter.effective(both, "oldline"))
        assertNull("one line has nothing to filter", LineFilter.effective(listOf(N8_LINE), "n8builds"))
        assertNull(LineFilter.effective(emptyList(), "n8builds"))
    }

    @Test
    fun `no filter keeps every item, including one with no line`() {
        assertTrue(LineFilter.matches(item("a", TFP_LINE), null))
        assertTrue(LineFilter.matches(item("b", null), null))
    }

    @Test
    fun `a filter keeps only the items on that line`() {
        val items = listOf(item("a", TFP_LINE), item("b", N8_LINE), item("c", null), item("d", TFP_LINE))
        assertEquals(listOf("a", "d"), items.filter { LineFilter.matches(it, "techforpros") }.map { it.id })
        assertEquals(listOf("b"), items.filter { LineFilter.matches(it, "n8builds") }.map { it.id })
    }
}

class LineChoicesPersistenceTest {
    private class FakeLinesApi(var answer: HubResult<List<LineInfo>>) : LinesApi {
        override suspend fun lines(session: AppSession) = answer
    }

    private val store = MemoryStore()
    private fun directory(answer: HubResult<List<LineInfo>> = HubResult.Failed(HubError.NoNetwork)) =
        LineDirectory(FakeLinesApi(answer), FakeCipher(), store)

    @Test
    fun `both choices survive a restart`() = runBlocking {
        val first = directory(HubResult.Ok(listOf(N8_LINE, TFP_LINE)))
        first.refresh(TEST_SESSION)
        first.pick("techforpros")
        first.setFilter("n8builds")

        val restarted = directory()
        assertEquals(TFP_LINE, restarted.selected())
        assertEquals("techforpros", restarted.headerFor(null))
        assertEquals("n8builds", LineFilter.effective(restarted.lines.value, restarted.filter.value))
    }

    @Test
    fun `clearing the filter removes it from storage`() = runBlocking {
        val dir = directory(HubResult.Ok(listOf(N8_LINE, TFP_LINE)))
        dir.refresh(TEST_SESSION)
        dir.setFilter("techforpros")
        dir.setFilter(null)
        assertNull(directory().filter.value)
    }

    @Test
    fun `a remembered line that is gone falls back to the default line and to All`() = runBlocking {
        val dir = directory(HubResult.Ok(listOf(N8_LINE, TFP_LINE)))
        dir.refresh(TEST_SESSION)
        dir.pick("techforpros")
        dir.setFilter("techforpros")
        // The account later has two other lines.
        val other = LineInfo("newline", "New line", "0199", null)
        val changed = directory(HubResult.Ok(listOf(N8_LINE, other)))
        changed.refresh(TEST_SESSION)
        assertEquals(N8_LINE, changed.selected())
        assertEquals("n8builds", changed.headerFor(null))
        assertNull(LineFilter.effective(changed.lines.value, changed.filter.value))
    }

    @Test
    fun `sign out forgets both choices`() = runBlocking {
        val dir = directory(HubResult.Ok(listOf(N8_LINE, TFP_LINE)))
        dir.refresh(TEST_SESSION)
        dir.pick("techforpros")
        dir.setFilter("n8builds")
        dir.clear()
        assertTrue(store.values.isEmpty())
        assertNull(dir.filter.value)
        assertNull(dir.picked.value)
        assertFalse(directory().filter.value != null)
    }
}
