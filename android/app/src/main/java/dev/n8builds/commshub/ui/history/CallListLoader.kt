package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallHistoryApi
import dev.n8builds.commshub.data.CallListCache
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Loads the call list for one open list screen. It lives only as long as the screen: the screen
 * creates it and cancels [scope] when it closes, so nothing stays in memory afterwards.
 */
class CallListLoader(
    private val scope: CoroutineScope,
    private val api: CallHistoryApi,
    private val cache: CallListCache,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
) {
    private val _state = MutableStateFlow(CallListState())
    val state: StateFlow<CallListState> = _state.asStateFlow()
    private var job: Job? = null

    /** Shows the phone's last copy at once, then asks the server. */
    fun start() {
        session()?.let { current -> cache.load(current.deviceId)?.let { saved -> update { CallListReducer.saved(it, saved) } } }
        refresh()
    }

    fun refresh() {
        val current = session() ?: return
        val busy = _state.value.load.let { it == ListLoad.INITIAL || it == ListLoad.REFRESHING }
        if (busy) return
        update(CallListReducer::refreshStarted)
        // A page still loading belongs to the list this refresh replaces.
        job?.cancel()
        job = scope.launch {
            when (val result = api.list(current, cursor = null, limit = PAGE_SIZE)) {
                is HubResult.Ok -> {
                    update { CallListReducer.refreshed(it, result.value) }
                    // The next refresh failing must not lose this list, so it is saved at once.
                    cache.save(current.deviceId, result.value.calls)
                }
                is HubResult.Failed -> failed(result.error)
            }
        }
    }

    fun loadMore() {
        val current = session() ?: return
        val cursor = _state.value.nextCursor ?: return
        update(CallListReducer::moreStarted)
        if (_state.value.load != ListLoad.MORE) return
        job = scope.launch {
            when (val result = api.list(current, cursor = cursor, limit = PAGE_SIZE)) {
                is HubResult.Ok -> update { CallListReducer.moreLoaded(it, result.value) }
                is HubResult.Failed -> failed(result.error)
            }
        }
    }

    /** The owner opened this call: it no longer counts as new in the list or in the phone's copy. */
    fun markSeen(id: String) {
        update { CallListReducer.seen(it, id) }
        val current = session() ?: return
        if (!_state.value.showingSaved) cache.save(current.deviceId, _state.value.items)
    }

    private fun failed(error: HubError) {
        if (error == HubError.SessionRevoked) onSessionRevoked()
        update { CallListReducer.failed(it, error) }
    }

    private inline fun update(change: (CallListState) -> CallListState) {
        _state.value = change(_state.value)
    }

    private companion object {
        const val PAGE_SIZE = 30
    }
}
