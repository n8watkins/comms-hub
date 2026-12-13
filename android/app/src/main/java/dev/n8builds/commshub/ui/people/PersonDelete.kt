package dev.n8builds.commshub.ui.people

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.DataStorageApi
import dev.n8builds.commshub.data.PersonDeletion
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.history.ActionPillHeight
import dev.n8builds.commshub.ui.history.ActionPillPadding
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.settings.DataStorageText
import dev.n8builds.commshub.ui.settings.counted
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Where "Delete data" is: two questions, then the work, then what was removed. */
enum class DeleteStep { IDLE, ASK, CONFIRM, WORKING, DONE }

data class PersonDeleteState(
    val step: DeleteStep = DeleteStep.IDLE,
    /** What was removed so far, summed over the requests. */
    val removed: PersonDeletion? = null,
    /** Why the last request failed; what was removed before it is in [removed]. */
    val error: HubError? = null,
)

/**
 * "Delete this person's data" (`POST /api/people/:number/delete`). The owner answers two questions first. The server
 * removes a bounded batch per request and says whether more is left, so the controller asks again until it is done
 * (at most [maxRounds] times), summing what each answer removed.
 */
class PersonDeleteController(
    private val scope: CoroutineScope,
    private val api: DataStorageApi,
    private val number: String,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    /** The server removed something: the thread loads again. */
    private val onDeleted: () -> Unit,
    private val maxRounds: Int = 20,
) {
    private val _state = MutableStateFlow(PersonDeleteState())
    val state: StateFlow<PersonDeleteState> = _state.asStateFlow()

    fun start() {
        if (_state.value.step == DeleteStep.IDLE || _state.value.step == DeleteStep.DONE) _state.value = PersonDeleteState(step = DeleteStep.ASK)
    }

    fun next() {
        if (_state.value.step == DeleteStep.ASK) _state.value = _state.value.copy(step = DeleteStep.CONFIRM)
    }

    fun cancel() {
        if (_state.value.step != DeleteStep.WORKING) _state.value = PersonDeleteState()
    }

    fun delete() {
        if (_state.value.step != DeleteStep.CONFIRM) return
        val current = session() ?: return
        _state.value = PersonDeleteState(step = DeleteStep.WORKING)
        scope.launch {
            var total: PersonDeletion? = null
            var error: HubError? = null
            for (round in 1..maxRounds) {
                when (val result = api.deletePerson(current, number)) {
                    is HubResult.Ok -> {
                        total = total?.plus(result.value) ?: result.value
                        if (result.value.done) break
                    }
                    is HubResult.Failed -> {
                        if (result.error == HubError.SessionRevoked) onSessionRevoked()
                        error = result.error
                        break
                    }
                }
            }
            _state.value = PersonDeleteState(step = DeleteStep.DONE, removed = total, error = error)
            if (total != null) onDeleted()
        }
    }

    private fun PersonDeletion.plus(next: PersonDeletion) = PersonDeletion(
        calls = calls + next.calls,
        recordings = recordings + next.recordings,
        transcripts = transcripts + next.transcripts,
        texts = texts + next.texts,
        meetings = meetings + next.meetings,
        upcomingMeetingsKept = maxOf(upcomingMeetingsKept, next.upcomingMeetingsKept),
        done = next.done,
    )
}

/** The person screen's "Delete data" pill: outlined like Block, in the error color. */
@Composable
fun PersonDeleteButton(busy: Boolean, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        enabled = !busy,
        contentPadding = ActionPillPadding,
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
        modifier = Modifier.heightIn(min = ActionPillHeight),
    ) {
        if (busy) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        } else {
            Icon(Icons.Outlined.DeleteOutline, contentDescription = null, modifier = Modifier.size(18.dp))
        }
        Text(stringResource(R.string.person_delete_action), modifier = Modifier.padding(start = 8.dp), maxLines = 1)
    }
}

/** The two questions and the answer, drawn from [state]; nothing while [DeleteStep.IDLE] or [DeleteStep.WORKING]. */
@Composable
fun PersonDeleteDialogs(state: PersonDeleteState, who: String, texts: Boolean, onNext: () -> Unit, onDelete: () -> Unit, onCancel: () -> Unit) {
    when (state.step) {
        DeleteStep.ASK -> AlertDialog(
            onDismissRequest = onCancel,
            title = { Text(stringResource(R.string.person_delete_title, who)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(stringResource(if (texts) R.string.person_delete_body_texts else R.string.person_delete_body), style = MaterialTheme.typography.bodyLarge)
                    Text(stringResource(R.string.person_delete_kept), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            },
            confirmButton = {
                TextButton(onClick = onNext, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.person_delete_continue)) }
            },
            dismissButton = {
                TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.cancel)) }
            },
        )
        DeleteStep.CONFIRM -> AlertDialog(
            onDismissRequest = onCancel,
            title = { Text(stringResource(R.string.person_delete_final_title)) },
            text = { Text(stringResource(R.string.person_delete_final_body, who), style = MaterialTheme.typography.bodyLarge) },
            confirmButton = {
                TextButton(
                    onClick = onDelete,
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.person_delete_confirm)) }
            },
            dismissButton = {
                TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.cancel)) }
            },
        )
        DeleteStep.DONE -> AlertDialog(
            onDismissRequest = onCancel,
            title = { Text(stringResource(R.string.person_delete_done_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(removedSentence(state.removed), style = MaterialTheme.typography.bodyLarge)
                    val kept = state.removed?.upcomingMeetingsKept ?: 0
                    if (kept > 0) {
                        Text(
                            stringResource(R.string.person_delete_kept_meetings, pluralStringResource(R.plurals.person_delete_meetings, kept, kept)),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    state.error?.let {
                        Text(stringResource(R.string.person_delete_failed, problemText(it)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.person_delete_ok)) }
            },
        )
        DeleteStep.IDLE, DeleteStep.WORKING -> Unit
    }
}

/** "Removed 4 calls, 2 recordings and 3 transcripts." or "There was nothing to delete." */
@Composable
private fun removedSentence(removed: PersonDeletion?): String {
    val r = removed ?: return stringResource(R.string.person_delete_nothing)
    val parts = buildList {
        if (r.calls > 0) add(counted(R.plurals.data_storage_calls, r.calls))
        if (r.recordings > 0) add(counted(R.plurals.data_storage_recordings, r.recordings))
        if (r.transcripts > 0) add(counted(R.plurals.data_storage_transcripts, r.transcripts))
        if (r.texts > 0) add(pluralStringResource(R.plurals.person_delete_texts, r.texts, r.texts))
        if (r.meetings > 0) add(pluralStringResource(R.plurals.person_delete_past_meetings, r.meetings, r.meetings))
    }
    if (parts.isEmpty()) return stringResource(R.string.person_delete_nothing)
    return stringResource(R.string.person_delete_removed, DataStorageText.join(parts))
}
