package dev.n8builds.commshub.ui.people

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.HistoryItem
import dev.n8builds.commshub.data.PersonHistory
import dev.n8builds.commshub.data.TextingApi
import dev.n8builds.commshub.data.TextingErrors
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Loads one person's history (`GET /api/people/:number/history`) for the open person screen: the newest page first,
 * older pages as the owner scrolls up, and the newest page again on a pull or after a text went out. Nothing is kept on
 * the phone. A 404 means the server has no person history: [onUnavailable] closes the screen without an error.
 */
class PersonController(
    private val scope: CoroutineScope,
    private val api: TextingApi,
    private val number: String,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val onUnavailable: () -> Unit,
    /** The server's texts in the feed were marked read (the notification and the badge follow). */
    private val onRead: (number: String) -> Unit = {},
    private val pageSize: Int = TextingApi.PAGE_SIZE,
) {
    private val _state = MutableStateFlow(PersonState())
    val state: StateFlow<PersonState> = _state.asStateFlow()
    private var job: Job? = null
    private var marking = false

    /** The first load, or a quiet refresh when something is on screen already. */
    fun start() {
        if (_state.value.items.isEmpty() && _state.value.person == null) load(FeedLoad.INITIAL) else refresh()
    }

    /** The newest page again, merged over what is loaded (a pull, a sent text, a status that may have moved). */
    fun refresh() {
        if (_state.value.load == FeedLoad.OLDER) return
        load(if (_state.value.person == null) FeedLoad.INITIAL else FeedLoad.REFRESHING)
    }

    fun loadOlder() {
        val state = _state.value
        val cursor = state.nextCursor ?: return
        if (state.load != FeedLoad.IDLE) return
        val current = session() ?: return
        _state.value = state.copy(load = FeedLoad.OLDER, olderFailed = false)
        job = scope.launch {
            when (val result = api.history(current, number, cursor, pageSize)) {
                is HubResult.Ok -> _state.value = PersonFeed.older(_state.value, result.value)
                is HubResult.Failed -> {
                    handle(result.error)
                    _state.value = _state.value.copy(load = FeedLoad.IDLE, olderFailed = true)
                }
            }
        }
    }

    /** Marks the person's texts read (`POST .../read`) when there is something unread; only while texts are in the feed. */
    fun markRead() {
        val state = _state.value
        if (marking || !state.texting || !PersonFeed.hasUnread(state)) return
        val current = session() ?: return
        marking = true
        scope.launch {
            val result = api.markRead(current, number)
            marking = false
            when (result) {
                is HubResult.Ok -> {
                    _state.value = _state.value.let { now ->
                        now.copy(items = now.items.map { item -> if (item is HistoryItem.Text) item.copy(text = item.text.copy(read = true)) else item })
                    }
                    onRead(number)
                }
                is HubResult.Failed -> handle(result.error)
            }
        }
    }

    private fun load(kind: FeedLoad) {
        val current = session() ?: return
        job?.cancel()
        _state.value = _state.value.copy(load = kind, olderFailed = false, error = null)
        job = scope.launch {
            when (val result = api.history(current, number, null, pageSize)) {
                is HubResult.Ok -> apply(result.value)
                is HubResult.Failed -> {
                    handle(result.error)
                    val now = _state.value
                    // A failed refresh keeps what is on screen; only a first load shows the failure.
                    _state.value = if (now.person == null) now.copy(load = FeedLoad.IDLE, error = result.error) else now.copy(load = FeedLoad.IDLE)
                }
            }
        }
    }

    private fun apply(page: PersonHistory) {
        _state.value = PersonFeed.newest(_state.value, page)
    }

    private fun handle(error: HubError) {
        when {
            error == HubError.SessionRevoked -> onSessionRevoked()
            TextingErrors.isMissingRoute(error) -> onUnavailable()
        }
    }
}
