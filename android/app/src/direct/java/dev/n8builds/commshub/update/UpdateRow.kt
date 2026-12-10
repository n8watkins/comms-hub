package dev.n8builds.commshub.update

import android.content.ActivityNotFoundException
import android.content.Intent
import android.util.Log
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.R

/**
 * The home screen's update card: quiet, under the status line, only when there is something to do.
 * "Version X is ready", the size and the notes, and one button.
 */
@Composable
fun UpdateRow(updates: AppUpdates) {
    val state by updates.state.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // Back from "Install unknown apps" or Android's installer: carry on.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { updates.onReturned() }

    val confirm = (state as? UpdateState.Installing)?.confirm
    LaunchedEffect(confirm) {
        if (confirm == null) return@LaunchedEffect
        try {
            context.startActivity(confirm)
        } catch (e: ActivityNotFoundException) {
            Log.w("UpdateRow", "No installer screen", e)
        }
        updates.onConfirmShown()
    }

    val current = state as? UpdateState.WithBuild ?: return
    val build = current.build
    val size = UpdatePolicy.sizeLabel(build.sizeBytes)

    when (current) {
        is UpdateState.Available -> UpdateCard(
            title = stringResource(R.string.update_ready_title, build.versionName),
            body = listOf(
                if (current.partialBytes > 0) {
                    stringResource(R.string.update_size_partial, UpdatePolicy.sizeLabel(current.partialBytes), size)
                } else {
                    size
                },
                build.notes,
            ).filter { it.isNotBlank() }.joinToString("\n"),
            action = stringResource(if (current.partialBytes > 0) R.string.update_resume else R.string.update_action),
            onAction = updates::update,
        )
        is UpdateState.Downloading -> UpdateCard(
            title = stringResource(R.string.update_downloading_title, build.versionName),
            body = stringResource(R.string.update_size_partial, UpdatePolicy.sizeLabel(current.bytes), size),
            progress = if (build.sizeBytes > 0) current.bytes.toFloat() / build.sizeBytes else 0f,
            action = stringResource(R.string.cancel),
            onAction = updates::cancelDownload,
        )
        is UpdateState.NeedsPermission -> UpdateCard(
            title = stringResource(R.string.update_permission_title),
            body = stringResource(R.string.update_permission_body),
            action = stringResource(R.string.update_open_settings),
            onAction = {
                try {
                    context.startActivity(updates.allowInstallsIntent())
                } catch (e: ActivityNotFoundException) {
                    Log.w("UpdateRow", "No unknown-apps settings screen", e)
                    context.startActivity(Intent(android.provider.Settings.ACTION_SETTINGS))
                }
            },
        )
        is UpdateState.ReadyToInstall -> UpdateCard(
            title = stringResource(R.string.update_downloaded_title, build.versionName),
            body = stringResource(R.string.update_downloaded_body),
            action = stringResource(R.string.update_install),
            onAction = updates::update,
        )
        is UpdateState.Installing -> UpdateCard(
            title = stringResource(R.string.update_installing_title, build.versionName),
            body = if (current.waitingForOwner) stringResource(R.string.update_installing_waiting) else "",
            action = if (current.waitingForOwner) stringResource(R.string.update_install) else null,
            onAction = updates::update,
        )
        is UpdateState.Failed -> UpdateCard(
            title = stringResource(R.string.update_failed_title, build.versionName),
            body = stringResource(problemText(current.problem)),
            action = stringResource(R.string.update_try_again),
            onAction = updates::update,
            isError = true,
        )
    }
}

private fun problemText(problem: UpdateProblem): Int = when (problem) {
    UpdateProblem.NETWORK -> R.string.update_problem_network
    UpdateProblem.SERVER -> R.string.update_problem_server
    UpdateProblem.SIGNED_OUT -> R.string.update_problem_signed_out
    UpdateProblem.WRONG_SIZE, UpdateProblem.WRONG_HASH -> R.string.update_problem_damaged
    UpdateProblem.IN_CALL -> R.string.update_problem_in_call
    UpdateProblem.NOT_SET_UP -> R.string.update_problem_not_set_up
    UpdateProblem.SIGNATURE -> R.string.update_problem_signature
    UpdateProblem.NO_SPACE -> R.string.update_problem_no_space
    UpdateProblem.INSTALL_FAILED -> R.string.update_problem_install
}

@Composable
private fun UpdateCard(
    title: String,
    body: String,
    action: String?,
    onAction: () -> Unit,
    progress: Float? = null,
    isError: Boolean = false,
) {
    Card(
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            contentColor = MaterialTheme.colorScheme.onSurface,
        ),
        modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
    ) {
        Row(
            modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(
                if (isError) Icons.Outlined.ErrorOutline else Icons.Outlined.SystemUpdate,
                contentDescription = null,
                tint = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(text = title, style = MaterialTheme.typography.titleSmall)
                if (body.isNotEmpty()) {
                    Text(
                        text = body,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (progress != null) {
                    LinearProgressIndicator(
                        progress = { progress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    )
                }
            }
            if (action != null) {
                TextButton(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(action)
                }
            }
        }
    }
}
