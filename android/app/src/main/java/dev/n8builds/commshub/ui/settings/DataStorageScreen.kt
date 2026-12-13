package dev.n8builds.commshub.ui.settings

import androidx.annotation.PluralsRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.RetentionPeriod
import dev.n8builds.commshub.data.RetentionSettings
import dev.n8builds.commshub.data.StorageUse
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.theme.LocalCallColors
import java.time.Instant
import java.time.ZoneId

/** How long internal logs are kept; fixed on the server (LOG_KEEP_DAYS in worker/src/retention.ts). */
private const val LOG_DAYS = 30

/** "1 recording", "4,210 calls": a count plural whose number is passed already grouped. */
@Composable
fun counted(@PluralsRes id: Int, n: Int): String = pluralStringResource(id, n, DataStorageText.count(n))

/** What Data and storage does; the controller's calls in the app, nothing in the screenshot tests. */
class DataStorageActions(
    val onChoose: (RetentionKind) -> Unit,
    val onPick: (RetentionPeriod) -> Unit,
    val onDismissChoice: () -> Unit,
    val onApplyRecommended: () -> Unit,
    val onConfirm: () -> Unit,
    val onCancelConfirm: () -> Unit,
    val onRetry: () -> Unit,
) {
    companion object {
        val NONE = DataStorageActions({}, {}, {}, {}, {}, {}, {})
    }
}

/**
 * The Data and storage screen's content: the space used, the suggestion while nothing is chosen, the two periods and
 * what is always kept. The choice list and the "this deletes N" question open over it from [state].
 */
@Composable
fun DataStoragePage(
    state: DataStorageState,
    actions: DataStorageActions,
    highlight: SettingKey?,
    now: Instant = remember { Instant.now() },
    zone: ZoneId = remember { ZoneId.systemDefault() },
) {
    SettingsIntro(stringResource(R.string.data_storage_intro))
    // A failed load, preview or save says why; what is on screen stays.
    state.error?.let { error ->
        SettingsIntro(stringResource(R.string.data_storage_failed, problemText(error)), color = MaterialTheme.colorScheme.error)
    }

    SettingsGroupHeading(stringResource(R.string.data_storage_heading_space))
    SettingsCard {
        Setting(SettingKey.STORAGE_USE, highlight = highlight) {
            val storage = state.storage
            if (storage == null && state.error != null && !state.loading) {
                SettingsItem(
                    title = stringResource(R.string.data_storage_database_title),
                    value = stringResource(R.string.data_storage_database_unknown),
                    valueColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    onClick = actions.onRetry,
                    onClickLabel = stringResource(R.string.data_storage_retry),
                    trailing = { Text(stringResource(R.string.data_storage_retry), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary) },
                )
            } else if (storage == null) {
                SettingsItem(
                    title = stringResource(R.string.data_storage_database_title),
                    value = stringResource(if (state.loading) R.string.data_storage_loading else R.string.data_storage_database_unknown),
                    valueColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                StorageRows(storage, now, zone)
            }
        }
    }

    val retention = state.retention ?: return
    if (!retention.chosen) {
        Spacer(Modifier.height(12.dp))
        SettingsCard {
            Setting(SettingKey.RETENTION_SUGGESTION, highlight = highlight) { Suggestion(retention, working = state.working, onApply = actions.onApplyRecommended) }
        }
    }

    SettingsGroupHeading(stringResource(R.string.data_storage_heading_keep))
    SettingsCard {
        Setting(SettingKey.RETENTION_RECORDINGS, highlight = highlight) {
            PeriodRow(
                title = stringResource(R.string.data_storage_recordings_title),
                body = stringResource(R.string.data_storage_recordings_body),
                period = retention.recordings,
                chosen = retention.chosen,
                enabled = !state.working,
                onClick = { actions.onChoose(RetentionKind.RECORDINGS) },
            )
        }
        SettingsDivider()
        Setting(SettingKey.RETENTION_TRANSCRIPTS, highlight = highlight) {
            PeriodRow(
                title = stringResource(R.string.data_storage_transcripts_title),
                body = stringResource(R.string.data_storage_transcripts_body),
                period = retention.transcripts,
                chosen = retention.chosen,
                enabled = !state.working,
                onClick = { actions.onChoose(RetentionKind.TRANSCRIPTS) },
            )
        }
    }
    // A footnote under the card: what no period touches.
    Text(
        stringResource(R.string.data_storage_keep_note, pluralStringResource(R.plurals.data_storage_days, LOG_DAYS, LOG_DAYS)),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(start = 36.dp, end = 24.dp, top = 10.dp),
    )

    state.choosing?.let { kind ->
        RetentionChoiceDialog(
            kind = kind,
            current = if (kind == RetentionKind.RECORDINGS) retention.recordings else retention.transcripts,
            recommended = if (kind == RetentionKind.RECORDINGS) retention.recommendedRecordings else retention.recommendedTranscripts,
            onPick = actions.onPick,
            onDismiss = actions.onDismissChoice,
        )
    }
    state.confirm?.let { change -> RetentionConfirmDialog(change, onConfirm = actions.onConfirm, onCancel = actions.onCancelConfirm) }
}

@Composable
private fun StorageRows(storage: StorageUse, now: Instant, zone: ZoneId) {
    val warn = LocalCallColors.current.connecting
    val limit = DataStorageText.size(storage.backupLimitBytes)
    SettingsItem(
        title = stringResource(R.string.data_storage_database_title),
        value = storage.databaseBytes?.let { stringResource(R.string.data_storage_database_value, DataStorageText.size(it), limit) }
            ?: stringResource(R.string.data_storage_database_unknown),
        valueColor = if (storage.attention) warn else MaterialTheme.colorScheme.primary,
        body = stringResource(if (storage.attention) R.string.data_storage_database_attention else R.string.data_storage_database_body, limit),
    )
    SettingsDivider()
    SettingsItem(
        title = stringResource(R.string.data_storage_audio_title),
        value = stringResource(
            R.string.data_storage_audio_value,
            counted(R.plurals.data_storage_recordings, storage.recordings),
            DataStorageText.size(storage.recordingBytes),
        ),
        body = stringResource(R.string.data_storage_storage_body),
    )
    SettingsDivider()
    val calls = counted(R.plurals.data_storage_calls, storage.calls)
    SettingsItem(
        title = stringResource(R.string.data_storage_calls_title),
        value = DataStorageText.day(storage.oldest, now, zone)?.let { stringResource(R.string.data_storage_calls_value, calls, it) } ?: calls,
    )
}

@Composable
private fun Suggestion(retention: RetentionSettings, working: Boolean, onApply: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(stringResource(R.string.data_storage_suggest_title), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        Text(
            stringResource(
                R.string.data_storage_suggest_body,
                stringResource(DataStorageText.label(retention.recommendedRecordings)),
                stringResource(DataStorageText.label(retention.recommendedTranscripts)),
            ),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FilledTonalButton(onClick = onApply, enabled = !working, modifier = Modifier.padding(top = 6.dp).heightIn(min = 48.dp)) {
            if (working) {
                CircularProgressIndicator(modifier = Modifier.padding(end = 8.dp).size(18.dp), strokeWidth = 2.dp)
            }
            Text(stringResource(R.string.data_storage_suggest_apply))
        }
    }
}

@Composable
private fun PeriodRow(title: String, body: String, period: RetentionPeriod, chosen: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val label = stringResource(DataStorageText.label(period))
    SettingsItem(
        title = title,
        value = if (chosen) label else stringResource(R.string.data_storage_not_chosen, label),
        valueColor = if (chosen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
        body = body,
        onClick = onClick,
        enabled = enabled,
        chevron = true,
    )
}

/** The six periods, the current one selected and the server's suggestion marked. A tap picks and closes. */
@Composable
fun RetentionChoiceDialog(
    kind: RetentionKind,
    current: RetentionPeriod,
    recommended: RetentionPeriod,
    onPick: (RetentionPeriod) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(stringResource(if (kind == RetentionKind.RECORDINGS) R.string.retention_choose_recordings else R.string.retention_choose_transcripts))
        },
        text = {
            Column(modifier = Modifier.selectableGroup()) {
                RetentionPeriod.entries.forEach { period ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .selectable(selected = period == current, role = Role.RadioButton, onClick = { onPick(period) }),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        RadioButton(selected = period == current, onClick = null)
                        Text(stringResource(DataStorageText.label(period)), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        if (period == recommended) {
                            Text(stringResource(R.string.retention_recommended), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.cancel)) }
        },
    )
}

/** "This deletes 14 recordings and 3 transcripts older than 90 days. This cannot be undone." */
@Composable
fun RetentionConfirmDialog(change: RetentionChange, onConfirm: () -> Unit, onCancel: () -> Unit) {
    val p = change.preview
    val recordings = counted(R.plurals.data_storage_recordings, p.recordings)
    val transcripts = counted(R.plurals.data_storage_transcripts, p.transcripts)
    val recPeriod = stringResource(DataStorageText.label(change.recordings)).lowercase()
    val txPeriod = stringResource(DataStorageText.label(change.transcripts)).lowercase()
    val sentence = when {
        p.recordings > 0 && p.transcripts > 0 && change.recordings == change.transcripts ->
            stringResource(R.string.retention_confirm_same, recordings, transcripts, recPeriod)
        p.recordings > 0 && p.transcripts > 0 -> stringResource(R.string.retention_confirm_both, recordings, recPeriod, transcripts, txPeriod)
        p.recordings > 0 -> stringResource(R.string.retention_confirm_one, recordings, recPeriod)
        else -> stringResource(R.string.retention_confirm_one, transcripts, txPeriod)
    }
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text(stringResource(R.string.retention_confirm_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(sentence, style = MaterialTheme.typography.bodyLarge)
                Text(stringResource(R.string.retention_confirm_final), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = {
            TextButton(
                onClick = onConfirm,
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Text(stringResource(R.string.retention_confirm_delete)) }
        },
        dismissButton = {
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.cancel)) }
        },
    )
}
