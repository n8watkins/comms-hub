package dev.n8builds.commshub.ui.block

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.BlockListApi
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Which of the numbers on one screen are blocked, which are being changed, and what went wrong last. */
data class BlockState(
    val blocked: Set<String> = emptySet(),
    val busy: Set<String> = emptySet(),
    /** The last failure, kept until the next try starts. */
    val error: HubError? = null,
)

/**
 * Blocks and unblocks the numbers of one open screen (a call, a voicemail or a contact). The server
 * is the only block list: [initial] is what the server said when the screen loaded, and a number
 * changes here only after the server accepted the change.
 */
class BlockController(
    private val scope: CoroutineScope,
    private val api: BlockListApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    initial: Set<String>,
) {
    private val _state = MutableStateFlow(BlockState(blocked = initial))
    val state: StateFlow<BlockState> = _state.asStateFlow()

    /** Blocks [number] when it is not blocked, unblocks it when it is. A number already being changed is left alone. */
    fun toggle(number: String) {
        val current = session() ?: return
        val before = _state.value
        if (number in before.busy) return
        val block = number !in before.blocked
        _state.value = before.copy(busy = before.busy + number, error = null)
        scope.launch {
            val result = if (block) api.block(current, number) else api.unblock(current, number)
            when (result) {
                is HubResult.Ok -> update {
                    it.copy(busy = it.busy - number, blocked = if (block) it.blocked + number else it.blocked - number)
                }
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    update { it.copy(busy = it.busy - number, error = result.error) }
                }
            }
        }
    }

    private inline fun update(change: (BlockState) -> BlockState) {
        _state.value = change(_state.value)
    }
}
