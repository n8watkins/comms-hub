package dev.n8builds.commshub.ui.texts

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.Conversation
import dev.n8builds.commshub.data.ConversationPage
import dev.n8builds.commshub.data.TextingApi
import dev.n8builds.commshub.data.TextingErrors
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.history.ListLoad
import dev.n8builds.commshub.ui.messages.MessageFilter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.time.DateTimeException
import java.time.Instant

/** The conversations list as one value: one row per person, newest first. Nothing of it is kept on the phone. */
data class ConversationsState(
    val items: List<Conversation> = emptyList(),
    val nextCursor: String? = null,
    val load: ListLoad = ListLoad.IDLE,
    val error: HubError? = null,
    val moreFailed: Boolean = false,
    val loadedOnce: Boolean = false,
)

/** The conversations list's paging, as pure functions so they are unit tested. */
object ConversationsReducer {

    /**
     * A fresh first page. When older pages were loaded, the conversations below the page that did not move into it stay
     * (with their cursor), so a refresh does not shorten a list the owner scrolled.
     */
    fun refreshed(state: ConversationsState, page: ConversationPage): ConversationsState {
        val oldest = page.conversations.lastOrNull()?.let(::timeOf)
        val fresh = page.conversations.mapTo(HashSet()) { it.number }
        val tail = if (oldest == null || page.nextCursor == null || state.items.size <= page.conversations.size) {
            emptyList()
        } else {
            state.items.filter { it.number !in fresh && timeOf(it) <= oldest }
        }
        return ConversationsState(
            items = page.conversations + tail,
            nextCursor = if (tail.isEmpty()) page.nextCursor else state.nextCursor ?: page.nextCursor,
            load = ListLoad.IDLE,
            loadedOnce = true,
        )
    }

    fun more(state: ConversationsState, page: ConversationPage): ConversationsState {
        val known = state.items.mapTo(HashSet()) { it.number }
        return state.copy(items = state.items + page.conversations.filter { it.number !in known }, nextCursor = page.nextCursor, load = ListLoad.IDLE)
    }

    fun failed(state: ConversationsState, error: HubError): ConversationsState =
        state.copy(load = ListLoad.IDLE, error = error, moreFailed = state.load == ListLoad.MORE, loadedOnce = true)

    fun canLoadMore(state: ConversationsState): Boolean = state.nextCursor != null && state.load == ListLoad.IDLE && state.error == null

    /** The owner opened this person's texts: no unread mark on the row any more. */
    fun read(state: ConversationsState, number: String): ConversationsState =
        state.copy(items = state.items.map { if (it.number == number && it.unread > 0) it.copy(unread = 0) else it })

    fun timeOf(conversation: Conversation): Instant = instant(conversation.lastMessage?.at)
}

/**
 * Loads the conversations for the Messages tab while texting is on. Like the call lists it lives above the tab switch
 * and refreshes quietly when the tab is shown again. A `texting_off` answer tells [onTextingOff], which hides texting.
 */
class ConversationsLoader(
    private val scope: CoroutineScope,
    private val api: TextingApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val onTextingOff: () -> Unit,
) {
    private val _state = MutableStateFlow(ConversationsState())
    val state: StateFlow<ConversationsState> = _state.asStateFlow()
    private var job: Job? = null

    fun show() = refresh()

    fun refresh() {
        val current = session() ?: return
        val now = _state.value
        if (now.load == ListLoad.INITIAL || now.load == ListLoad.REFRESHING) return
        job?.cancel()
        _state.value = now.copy(load = if (now.items.isEmpty()) ListLoad.INITIAL else ListLoad.REFRESHING, error = null, moreFailed = false)
        job = scope.launch {
            when (val result = api.conversations(current, cursor = null)) {
                is HubResult.Ok -> _state.value = ConversationsReducer.refreshed(_state.value, result.value)
                is HubResult.Failed -> failed(result.error)
            }
        }
    }

    fun loadMore() {
        val current = session() ?: return
        val now = _state.value
        val cursor = now.nextCursor ?: return
        if (now.load != ListLoad.IDLE) return
        _state.value = now.copy(load = ListLoad.MORE, error = null, moreFailed = false)
        job = scope.launch {
            when (val result = api.conversations(current, cursor = cursor)) {
                is HubResult.Ok -> _state.value = ConversationsReducer.more(_state.value, result.value)
                is HubResult.Failed -> failed(result.error)
            }
        }
    }

    fun markRead(number: String) {
        _state.value = ConversationsReducer.read(_state.value, number)
    }

    private fun failed(error: HubError) {
        if (error == HubError.SessionRevoked) onSessionRevoked()
        if (TextingErrors.isTextingOff(error)) onTextingOff()
        _state.value = ConversationsReducer.failed(_state.value, error)
    }
}

/** One row of the Messages tab while texting is on: a message (a call) or a person's texts. */
sealed interface InboxRow {
    val at: String
    val key: String

    data class Message(val call: CallItem) : InboxRow {
        override val at: String get() = call.startedAt
        override val key: String get() = "call:${call.id}"
    }

    data class Texts(val conversation: Conversation) : InboxRow {
        override val at: String get() = conversation.lastMessage?.at.orEmpty()
        override val key: String get() = "texts:${conversation.number}"
    }
}

/** How the Messages tab mixes messages and conversations. Pure, so it is unit tested. */
object InboxMerge {

    /**
     * The rows for [filter], newest first. "All" mixes both lists by time; while one list has more pages to load, the
     * other is shown only down to the oldest loaded row of the first, so a row never appears above one that is newer.
     */
    fun rows(
        calls: List<CallItem>,
        callsMore: Boolean,
        conversations: List<Conversation>,
        conversationsMore: Boolean,
        filter: MessageFilter,
    ): List<InboxRow> = when (filter) {
        MessageFilter.TEXTS -> conversations.map { InboxRow.Texts(it) }
        MessageFilter.RECEPTIONIST, MessageFilter.VOICEMAIL -> calls.filter(filter::matches).map { InboxRow.Message(it) }
        MessageFilter.ALL -> {
            val callFloor = if (callsMore) calls.lastOrNull()?.let { instant(it.startedAt) } else null
            val textFloor = if (conversationsMore) conversations.lastOrNull()?.let(ConversationsReducer::timeOf) else null
            val messageRows = calls.filter { textFloor == null || instant(it.startedAt) >= textFloor }.map { InboxRow.Message(it) }
            val textRows = conversations.filter { callFloor == null || ConversationsReducer.timeOf(it) >= callFloor }.map { InboxRow.Texts(it) }
            (messageRows + textRows).sortedByDescending { instant(it.at) }
        }
    }
}

internal fun instant(value: String?): Instant = try {
    if (value == null) Instant.EPOCH else Instant.parse(value)
} catch (_: DateTimeException) {
    Instant.EPOCH
}
