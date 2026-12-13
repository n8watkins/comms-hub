package dev.n8builds.commshub.ui.search

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** What the search screen is doing. */
enum class SearchPhase {
    /** Fewer than 2 characters: nothing is asked. */
    TOO_SHORT,

    /** Waiting out the typing pause, or for the server. */
    SEARCHING,
    RESULTS,
    NO_MATCH,
    FAILED,
}

/** The search as one value. It lives only as long as the open search screen: nothing here is saved. */
data class SearchState(
    val phase: SearchPhase = SearchPhase.TOO_SHORT,
    /** The query the results are for (normalized). */
    val query: String = "",
    val hits: List<SearchHit> = emptyList(),
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val moreFailed: Boolean = false,
    val error: HubError? = null,
)

/**
 * Runs the searches of one open search screen. Typing waits [debounceMillis] after the last key before asking the server,
 * and a new query cancels the one before it (waiting or in flight), so a slow answer to an old query never replaces the
 * results of the new one. Results, queries and failures are held in memory only: no history, no log.
 */
class SearchLoader(
    private val scope: CoroutineScope,
    private val api: SearchApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val debounceMillis: Long = DEBOUNCE_MILLIS,
) {
    private val _state = MutableStateFlow(SearchState())
    val state: StateFlow<SearchState> = _state.asStateFlow()
    private var job: Job? = null
    private var moreJob: Job? = null

    /** The text in the field changed. */
    fun onQueryChange(raw: String) {
        val query = SearchQuery.normalize(raw)
        if (query == _state.value.query && _state.value.phase != SearchPhase.FAILED) return
        job?.cancel()
        moreJob?.cancel()
        if (!SearchQuery.searchable(query)) {
            _state.value = SearchState(query = query)
            return
        }
        // The old results stay on screen until the new ones arrive, so the list does not flash on every key.
        _state.value = _state.value.copy(phase = SearchPhase.SEARCHING, query = query, loadingMore = false, moreFailed = false, error = null)
        job = scope.launch {
            delay(debounceMillis)
            run(query)
        }
    }

    /** Asks again for the current query, at once (the retry button). */
    fun retry() {
        val query = _state.value.query
        if (!SearchQuery.searchable(query)) return
        job?.cancel()
        moreJob?.cancel()
        _state.value = _state.value.copy(phase = SearchPhase.SEARCHING, loadingMore = false, moreFailed = false, error = null)
        job = scope.launch { run(query) }
    }

    /** The next page of the current query. */
    fun loadMore() {
        val current = _state.value
        val cursor = current.nextCursor ?: return
        val login = session() ?: return
        if (current.phase != SearchPhase.RESULTS || current.loadingMore) return
        _state.value = current.copy(loadingMore = true, moreFailed = false)
        moreJob = scope.launch {
            when (val result = api.search(login, current.query, cursor)) {
                is HubResult.Ok -> _state.value = _state.value.copy(
                    hits = _state.value.hits + result.value.hits.filter { new -> _state.value.hits.none { it.id == new.id } },
                    nextCursor = result.value.nextCursor,
                    loadingMore = false,
                )
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    _state.value = _state.value.copy(loadingMore = false, moreFailed = true)
                }
            }
        }
    }

    private suspend fun run(query: String) {
        val login = session() ?: return
        when (val result = api.search(login, query)) {
            is HubResult.Ok -> _state.value = _state.value.copy(
                phase = if (result.value.hits.isEmpty()) SearchPhase.NO_MATCH else SearchPhase.RESULTS,
                hits = result.value.hits,
                nextCursor = result.value.nextCursor,
                error = null,
            )
            is HubResult.Failed -> {
                if (result.error == HubError.SessionRevoked) onSessionRevoked()
                // The list on screen may be for another query, so a failure shows the failure, not a stale list.
                _state.value = _state.value.copy(phase = SearchPhase.FAILED, hits = emptyList(), nextCursor = null, error = result.error)
            }
        }
    }

    companion object {
        const val DEBOUNCE_MILLIS = 300L
    }
}
