package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.DataStorageApi
import dev.n8builds.commshub.data.RetentionPeriod
import dev.n8builds.commshub.data.RetentionPreview
import dev.n8builds.commshub.data.RetentionSettings
import dev.n8builds.commshub.data.StorageUse
import dev.n8builds.commshub.data.TextingErrors
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The two things a period is chosen for. */
enum class RetentionKind { RECORDINGS, TRANSCRIPTS }

/** A change the server said would delete something, waiting for the owner to confirm it. */
data class RetentionChange(val recordings: RetentionPeriod, val transcripts: RetentionPeriod, val preview: RetentionPreview)

/** Everything the Data and storage screen shows. */
data class DataStorageState(
    val retention: RetentionSettings? = null,
    val storage: StorageUse? = null,
    /** The first load is running and nothing is on screen yet. */
    val loading: Boolean = true,
    /** The choice list open for one of the two rows, or null. */
    val choosing: RetentionKind? = null,
    /** The "this deletes N" question, or null. */
    val confirm: RetentionChange? = null,
    /** A preview or a save is on its way; the rows do not take taps meanwhile. */
    val working: Boolean = false,
    /** Why the last load, preview or save failed; cleared by the next try. */
    val error: HubError? = null,
) {
    /** The database is past the warning share of what the nightly backup can copy. */
    val attention: Boolean get() = storage?.attention == true
}

/**
 * Settings, Data and storage: the owner's two retention periods and what the server holds.
 *
 * A new period is never saved blind: the controller first asks the server what it would delete
 * (`/api/settings/retention/preview`). Nothing to delete: saved at once. Something: [DataStorageState.confirm] holds
 * the counts and nothing is saved until [confirm]. A failed preview saves nothing. A server without these routes
 * (404) calls [onUnavailable], which hides the category, and shows no error.
 */
class DataStorageController(
    private val scope: CoroutineScope,
    private val api: DataStorageApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val onUnavailable: () -> Unit,
) {
    private val _state = MutableStateFlow(DataStorageState())
    val state: StateFlow<DataStorageState> = _state.asStateFlow()

    /** Reads both the periods and the storage use; what is on screen stays when a refresh fails. */
    fun load() {
        val current = session() ?: return
        _state.value = _state.value.copy(error = null)
        scope.launch {
            val retention = async { api.retention(current) }
            val storage = async { api.storage(current) }
            val r = retention.await()
            val s = storage.await()
            val failure = (r as? HubResult.Failed)?.error ?: (s as? HubResult.Failed)?.error
            if (failure != null && handle(failure)) return@launch
            _state.value = _state.value.copy(
                retention = (r as? HubResult.Ok)?.value ?: _state.value.retention,
                storage = (s as? HubResult.Ok)?.value ?: _state.value.storage,
                loading = false,
                error = failure,
            )
        }
    }

    fun choose(kind: RetentionKind) {
        if (_state.value.working || _state.value.retention == null) return
        _state.value = _state.value.copy(choosing = kind, error = null)
    }

    fun dismissChoice() {
        _state.value = _state.value.copy(choosing = null)
    }

    /** The owner picked [period] in the choice list that is open. */
    fun pick(period: RetentionPeriod) {
        val s = _state.value
        val current = s.retention ?: return
        val kind = s.choosing ?: return
        _state.value = s.copy(choosing = null)
        when (kind) {
            RetentionKind.RECORDINGS -> propose(period, current.transcripts)
            RetentionKind.TRANSCRIPTS -> propose(current.recordings, period)
        }
    }

    /** The one tap that takes the server's suggestion for both. */
    fun applyRecommended() {
        val current = _state.value.retention ?: return
        propose(current.recommendedRecordings, current.recommendedTranscripts)
    }

    /** The owner confirmed the deletion the preview counted. */
    fun confirm() {
        val change = _state.value.confirm ?: return
        _state.value = _state.value.copy(confirm = null)
        save(change.recordings, change.transcripts)
    }

    fun cancelConfirm() {
        _state.value = _state.value.copy(confirm = null)
    }

    private fun propose(recordings: RetentionPeriod, transcripts: RetentionPeriod) {
        val current = session() ?: return
        if (_state.value.working) return
        _state.value = _state.value.copy(working = true, error = null)
        scope.launch {
            when (val result = api.preview(current, recordings, transcripts)) {
                is HubResult.Ok -> {
                    val preview = result.value
                    if (preview.recordings == 0 && preview.transcripts == 0) {
                        saveNow(current, recordings, transcripts)
                    } else {
                        _state.value = _state.value.copy(working = false, confirm = RetentionChange(recordings, transcripts, preview))
                    }
                }
                is HubResult.Failed -> {
                    if (handle(result.error)) return@launch
                    _state.value = _state.value.copy(working = false, error = result.error)
                }
            }
        }
    }

    private fun save(recordings: RetentionPeriod, transcripts: RetentionPeriod) {
        val current = session() ?: return
        _state.value = _state.value.copy(working = true, error = null)
        scope.launch { saveNow(current, recordings, transcripts) }
    }

    private suspend fun saveNow(current: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod) {
        when (val result = api.saveRetention(current, recordings, transcripts)) {
            is HubResult.Ok -> _state.value = _state.value.copy(working = false, retention = result.value)
            is HubResult.Failed -> {
                if (handle(result.error)) return
                _state.value = _state.value.copy(working = false, error = result.error)
            }
        }
    }

    /** True when the failure ends the screen (signed out, or a server without these routes). */
    private fun handle(error: HubError): Boolean = when {
        error == HubError.SessionRevoked -> {
            onSessionRevoked()
            _state.value = _state.value.copy(working = false, loading = false)
            true
        }
        TextingErrors.isMissingRoute(error) -> {
            _state.value = DataStorageState(loading = false)
            onUnavailable()
            true
        }
        else -> false
    }
}
