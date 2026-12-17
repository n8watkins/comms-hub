package app.commshub.data

import app.commshub.hub.HubError
import app.commshub.hub.HubResult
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
    private val both = listOf(MAIN_LINE, SECOND_LINE)

    @Test
    fun `a remembered line applies only while it is one of two or more lines`() {
        assertEquals("second", LineFilter.effective(both, "second"))
        assertNull(LineFilter.effective(both, null))
        assertNull("a line that is gone shows everything again", LineFilter.effective(both, "oldline"))
        assertNull("one line has nothing to filter", LineFilter.effective(listOf(MAIN_LINE), "main"))
        assertNull(LineFilter.effective(emptyList(), "main"))
    }

    @Test
    fun `no filter keeps every item, including one with no line`() {
        assertTrue(LineFilter.matches(item("a", SECOND_LINE), null))
        assertTrue(LineFilter.matches(item("b", null), null))
    }

    @Test
    fun `a filter keeps only the items on that line`() {
        val items = listOf(item("a", SECOND_LINE), item("b", MAIN_LINE), item("c", null), item("d", SECOND_LINE))
        assertEquals(listOf("a", "d"), items.filter { LineFilter.matches(it, "second") }.map { it.id })
        assertEquals(listOf("b"), items.filter { LineFilter.matches(it, "main") }.map { it.id })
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
        val first = directory(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE)))
        first.refresh(TEST_SESSION)
        first.pick("second")
        first.setFilter("main")

        val restarted = directory()
        assertEquals(SECOND_LINE, restarted.selected())
        assertEquals("second", restarted.headerFor(null))
        assertEquals("main", LineFilter.effective(restarted.lines.value, restarted.filter.value))
    }

    @Test
    fun `clearing the filter removes it from storage`() = runBlocking {
        val dir = directory(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE)))
        dir.refresh(TEST_SESSION)
        dir.setFilter("second")
        dir.setFilter(null)
        assertNull(directory().filter.value)
    }

    @Test
    fun `a remembered line that is gone falls back to the default line and to All`() = runBlocking {
        val dir = directory(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE)))
        dir.refresh(TEST_SESSION)
        dir.pick("second")
        dir.setFilter("second")
        // The account later has two other lines.
        val other = LineInfo("newline", "New line", "0199", null)
        val changed = directory(HubResult.Ok(listOf(MAIN_LINE, other)))
        changed.refresh(TEST_SESSION)
        assertEquals(MAIN_LINE, changed.selected())
        assertEquals("main", changed.headerFor(null))
        assertNull(LineFilter.effective(changed.lines.value, changed.filter.value))
    }

    @Test
    fun `sign out forgets both choices`() = runBlocking {
        val dir = directory(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE)))
        dir.refresh(TEST_SESSION)
        dir.pick("second")
        dir.setFilter("main")
        dir.clear()
        assertTrue(store.values.isEmpty())
        assertNull(dir.filter.value)
        assertNull(dir.picked.value)
        assertFalse(directory().filter.value != null)
    }
}
