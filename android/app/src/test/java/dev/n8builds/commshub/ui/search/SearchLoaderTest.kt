package dev.n8builds.commshub.ui.search

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SearchLoaderTest {

    private class FakeApi : SearchApi {
        val asked = mutableListOf<Pair<String, String?>>()
        val cancelled = mutableListOf<String>()
        val answers = ArrayDeque<CompletableDeferred<HubResult<SearchPage>>>()

        override suspend fun search(session: AppSession, query: String, cursor: String?): HubResult<SearchPage> {
            asked += query to cursor
            val answer = answers.removeFirst()
            try {
                return answer.await()
            } catch (e: CancellationException) {
                cancelled += query
                throw e
            }
        }
    }

    private fun hit(id: String) = SearchHit(id, "Name $id", "2026-03-01T10:00:00.000Z", SearchKind.RECEPTIONIST, SearchWhere.SUMMARY, SearchSnippet("a kitchen quote", 2, 15))
    private fun page(vararg ids: String, next: String? = null) = HubResult.Ok(SearchPage(ids.map(::hit), next))
    private fun answer(result: HubResult<SearchPage>) = CompletableDeferred(result)

    private val api = FakeApi()
    private var revoked = 0
    private val scope = TestScope(StandardTestDispatcher())
    private var loggedIn = true
    private fun loader() = SearchLoader(scope, api, { if (loggedIn) TEST_SESSION else null }, { revoked++ }, debounceMillis = 300)

    @Test
    fun `fewer than two characters ask nothing`() {
        val loader = loader()
        loader.onQueryChange("")
        loader.onQueryChange("k")
        loader.onQueryChange("  k ")
        scope.advanceUntilIdle()
        assertTrue(api.asked.isEmpty())
        assertEquals(SearchPhase.TOO_SHORT, loader.state.value.phase)
    }

    @Test
    fun `typing waits out the pause and asks once for the last text`() {
        val loader = loader()
        api.answers += answer(page("c1"))
        loader.onQueryChange("ki")
        scope.advanceTimeBy(200)
        loader.onQueryChange("kit")
        scope.advanceTimeBy(200)
        loader.onQueryChange("kitchen")
        scope.advanceTimeBy(299)
        scope.runCurrent()
        assertTrue("not asked before the pause ends", api.asked.isEmpty())
        assertEquals(SearchPhase.SEARCHING, loader.state.value.phase)
        scope.advanceTimeBy(2)
        scope.runCurrent()
        assertEquals(listOf("kitchen" to null), api.asked)
        assertEquals(SearchPhase.RESULTS, loader.state.value.phase)
        assertEquals(listOf("c1"), loader.state.value.hits.map { it.id })
    }

    @Test
    fun `typing again cancels the request in flight and its late answer is never shown`() {
        val loader = loader()
        val slow = CompletableDeferred<HubResult<SearchPage>>()
        api.answers += slow
        api.answers += answer(page("new"))
        loader.onQueryChange("kitchen")
        scope.advanceTimeBy(301)
        scope.runCurrent()
        assertEquals(listOf("kitchen"), api.asked.map { it.first })
        loader.onQueryChange("kitchen quote")
        scope.runCurrent()
        assertEquals(listOf("kitchen"), api.cancelled)
        scope.advanceTimeBy(301)
        scope.runCurrent()
        slow.complete(page("old"))
        scope.runCurrent()
        assertEquals(listOf("new"), loader.state.value.hits.map { it.id })
        assertEquals("kitchen quote", loader.state.value.query)
    }

    @Test
    fun `clearing the field cancels the pending search and shows the short state`() {
        val loader = loader()
        api.answers += answer(page("c1"))
        loader.onQueryChange("kitchen")
        scope.advanceTimeBy(100)
        loader.onQueryChange("")
        scope.advanceUntilIdle()
        assertTrue(api.asked.isEmpty())
        assertEquals(SearchState(phase = SearchPhase.TOO_SHORT), loader.state.value)
    }

    @Test
    fun `the same text again, such as a trailing space, asks nothing new`() {
        val loader = loader()
        api.answers += answer(page("c1"))
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        loader.onQueryChange("kitchen ")
        loader.onQueryChange(" kitchen")
        scope.advanceUntilIdle()
        assertEquals(1, api.asked.size)
    }

    @Test
    fun `no match is its own state and drops the old results`() {
        val loader = loader()
        api.answers += answer(page("c1"))
        api.answers += answer(page())
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        loader.onQueryChange("zebra")
        scope.advanceUntilIdle()
        assertEquals(SearchPhase.NO_MATCH, loader.state.value.phase)
        assertTrue(loader.state.value.hits.isEmpty())
    }

    @Test
    fun `a failure shows the failure, not a stale list, and retry asks again at once`() {
        val loader = loader()
        api.answers += answer(page("c1"))
        api.answers += answer(HubResult.Failed(HubError.Unreachable))
        api.answers += answer(page("c2"))
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        loader.onQueryChange("kitchen quote")
        scope.advanceUntilIdle()
        assertEquals(SearchPhase.FAILED, loader.state.value.phase)
        assertEquals(HubError.Unreachable, loader.state.value.error)
        assertTrue(loader.state.value.hits.isEmpty())
        loader.retry()
        scope.runCurrent()
        assertEquals(listOf("c2"), loader.state.value.hits.map { it.id })
        assertNull(loader.state.value.error)
    }

    @Test
    fun `a revoked session is reported`() {
        val loader = loader()
        api.answers += answer(HubResult.Failed(HubError.SessionRevoked))
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        assertEquals(1, revoked)
    }

    @Test
    fun `more results are appended without repeating a call`() {
        val loader = loader()
        api.answers += answer(page("c1", "c2", next = "cur1"))
        api.answers += answer(page("c2", "c3"))
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        loader.loadMore()
        scope.runCurrent()
        assertEquals("kitchen" to "cur1", api.asked.last())
        assertEquals(listOf("c1", "c2", "c3"), loader.state.value.hits.map { it.id })
        assertNull(loader.state.value.nextCursor)
    }

    @Test
    fun `a failed next page keeps the results and allows another try`() {
        val loader = loader()
        api.answers += answer(page("c1", next = "cur1"))
        api.answers += answer(HubResult.Failed(HubError.NoNetwork))
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        loader.loadMore()
        scope.runCurrent()
        assertTrue(loader.state.value.moreFailed)
        assertEquals(listOf("c1"), loader.state.value.hits.map { it.id })
        assertEquals("cur1", loader.state.value.nextCursor)
    }

    @Test
    fun `without a session nothing is asked`() {
        loggedIn = false
        val loader = loader()
        loader.onQueryChange("kitchen")
        scope.advanceUntilIdle()
        assertTrue(api.asked.isEmpty())
    }
}
