package dev.n8builds.commshub.ui.block

import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.material3.Icon
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.history.ActionPillHeight
import dev.n8builds.commshub.ui.history.ActionPillPadding
import dev.n8builds.commshub.ui.history.problemText

/**
 * "Block" or "Unblock" for one number. Blocking asks first, because blocked callers are rejected
 * without ringing; unblocking is one tap.
 */
@Composable
fun BlockButton(number: String, blocked: Boolean, busy: Boolean, onToggle: () -> Unit, pill: Boolean = false) {
    var confirming by rememberSaveable(number) { mutableStateOf(false) }
    val onClick = { if (blocked) onToggle() else confirming = true }
    val content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {
        if (busy) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
        } else {
            Icon(Icons.Outlined.Block, contentDescription = null, modifier = Modifier.size(18.dp))
        }
        Text(
            stringResource(if (blocked) R.string.block_unblock else R.string.block_block),
            modifier = Modifier.padding(start = 8.dp),
            maxLines = 1,
        )
    }
    if (pill) {
        // The call screen's secondary pill: outlined like Save contact, with the error color on the icon and label only.
        OutlinedButton(
            onClick = onClick,
            enabled = !busy,
            contentPadding = ActionPillPadding,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
            modifier = Modifier.heightIn(min = ActionPillHeight),
            content = content,
        )
    } else {
        TextButton(onClick = onClick, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp), content = content)
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.block_confirm_title, PhoneNumbers.formatForDisplay(number))) },
            text = { Text(stringResource(R.string.block_confirm_body)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirming = false
                        onToggle()
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.block_block)) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.block_cancel))
                }
            },
        )
    }
}

/** The sentence under a block button when the last change failed. */
@Composable
fun BlockError(error: HubError?) {
    if (error == null) return
    Text(
        text = stringResource(R.string.block_failed, problemText(error)),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
    )
}
