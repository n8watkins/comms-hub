package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallPage
import dev.n8builds.commshub.hub.HubError

/** What the list is busy with. */
enum class ListLoad { IDLE, INITIAL, REFRESHING, MORE }

/** The call list as one value, changed only by [CallListReducer]. */
data class CallListState(
    val items: List<CallItem> = emptyList(),
    /** The server's cursor for the next page; null at the end of the history. */
    val nextCursor: String? = null,
    val load: ListLoad = ListLoad.IDLE,
    /** The last failure, kept until the next try starts. */
    val error: HubError? = null,
    /** True when [error] is from loading a further page, so the list itself is current. */
    val moreFailed: Boolean = false,
    /** True while [items] is the phone's copy from the last time, not yet confirmed by the server. */
    val showingSaved: Boolean = false,
    /** True once a request has finished, so "nothing yet" is not confused with "not asked yet". */
    val loadedOnce: Boolean = false,
)

/** What the list screen shows. */
sealed interface CallListMode {
    data object Loading : CallListMode
    data object Empty : CallListMode
    data class Failed(val error: HubError) : CallListMode
    data object Content : CallListMode
}

object CallListReducer {

    fun mode(state: CallListState): CallListMode = when {
        state.items.isNotEmpty() -> CallListMode.Content
        state.error != null -> CallListMode.Failed(state.error)
        state.loadedOnce -> CallListMode.Empty
        else -> CallListMode.Loading
    }

    /** The phone's own copy, shown while the first request runs. Never replaces anything the server already gave. */
    fun saved(state: CallListState, items: List<CallItem>): CallListState =
        if (state.loadedOnce || state.items.isNotEmpty() || items.isEmpty()) state else state.copy(items = items, showingSaved = true)

    fun refreshStarted(state: CallListState): CallListState =
        if (state.load == ListLoad.INITIAL || state.load == ListLoad.REFRESHING) {
            state
        } else {
            state.copy(load = if (state.items.isEmpty()) ListLoad.INITIAL else ListLoad.REFRESHING, error = null, moreFailed = false)
        }

    fun refreshed(state: CallListState, page: CallPage): CallListState =
        CallListState(items = page.calls, nextCursor = page.nextCursor, load = ListLoad.IDLE, loadedOnce = true)

    /**
     * A background refresh of a list the owner already scrolled: the fresh first page replaces the head, and the older
     * pages already loaded stay below it (with the cursor that continues from them), so the list keeps its length
     * and the scroll position stays valid. A saved copy or an empty page is replaced as a whole.
     */
    fun refreshedKeepingLoaded(state: CallListState, page: CallPage): CallListState {
        val oldest = page.calls.lastOrNull()
        if (state.showingSaved || oldest == null || state.items.size <= page.calls.size) return refreshed(state, page)
        val fresh = page.calls.mapTo(HashSet()) { it.id }
        val tail = state.items.filter { it.id !in fresh && it.startedAt <= oldest.startedAt }
        if (tail.isEmpty()) return refreshed(state, page)
        return CallListState(
            items = page.calls + tail,
            nextCursor = state.nextCursor ?: page.nextCursor,
            load = ListLoad.IDLE,
            loadedOnce = true,
        )
    }

    fun canLoadMore(state: CallListState): Boolean =
        state.nextCursor != null && state.load == ListLoad.IDLE && !state.showingSaved && state.error == null

    /** Also the "try again" after a failed page, so an earlier error does not block it. */
    fun moreStarted(state: CallListState): CallListState =
        if (state.nextCursor != null && state.load == ListLoad.IDLE && !state.showingSaved) {
            state.copy(load = ListLoad.MORE, error = null, moreFailed = false)
        } else {
            state
        }

    fun moreLoaded(state: CallListState, page: CallPage): CallListState {
        val known = state.items.mapTo(HashSet()) { it.id }
        return state.copy(
            items = state.items + page.calls.filter { it.id !in known },
            nextCursor = page.nextCursor,
            load = ListLoad.IDLE,
        )
    }

    fun failed(state: CallListState, error: HubError): CallListState =
        state.copy(load = ListLoad.IDLE, error = error, moreFailed = state.load == ListLoad.MORE, loadedOnce = true)

    /** After the owner opened a call: it no longer counts as new. */
    fun seen(state: CallListState, id: String): CallListState =
        state.copy(items = state.items.map { if (it.id == id && !it.seen) it.copy(seen = true) else it })
}
