package dev.n8builds.commshub.ui.blocked

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.BlockListApi
import dev.n8builds.commshub.data.BlockedNumber
import dev.n8builds.commshub.data.BlockedNumbersApi
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

enum class BlockedPhase { LOADING, LOADED, FAILED }

data class BlockedNumbersState(
    val phase: BlockedPhase = BlockedPhase.LOADING,
    val items: List<BlockedNumber> = emptyList(),
    /** Numbers an unblock is in flight for. */
    val busy: Set<String> = emptySet(),
    /** Why the list could not be loaded ([BlockedPhase.FAILED]) or the last unblock failed; cleared by the next try. */
    val error: HubError? = null,
)

/**
 * The block list as the server has it. A number leaves the list only after the server accepted the unblock; a failure
 * keeps the number on screen with the reason.
 */
class BlockedNumbersController(
    private val scope: CoroutineScope,
    private val listApi: BlockedNumbersApi,
    private val blockApi: BlockListApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
) {
    private val _state = MutableStateFlow(BlockedNumbersState())
    val state: StateFlow<BlockedNumbersState> = _state.asStateFlow()

    fun load() {
        val current = session() ?: return
        val before = _state.value
        _state.value = before.copy(phase = if (before.items.isEmpty()) BlockedPhase.LOADING else before.phase, error = null)
        scope.launch {
            when (val result = listApi.list(current)) {
                is HubResult.Ok -> _state.value = _state.value.copy(phase = BlockedPhase.LOADED, items = result.value, error = null)
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    // A list already on screen stays; the sentence says the refresh failed.
                    val keep = _state.value.items.isNotEmpty()
                    _state.value = _state.value.copy(phase = if (keep) BlockedPhase.LOADED else BlockedPhase.FAILED, error = result.error)
                }
            }
        }
    }

    fun unblock(number: String) {
        val current = session() ?: return
        val before = _state.value
        if (number in before.busy) return
        _state.value = before.copy(busy = before.busy + number, error = null)
        scope.launch {
            when (val result = blockApi.unblock(current, number)) {
                is HubResult.Ok -> _state.value = _state.value.let { s ->
                    s.copy(busy = s.busy - number, items = s.items.filterNot { it.number == number })
                }
                is HubResult.Failed -> {
                    if (result.error == HubError.SessionRevoked) onSessionRevoked()
                    _state.value = _state.value.copy(busy = _state.value.busy - number, error = result.error)
                }
            }
        }
    }
}
