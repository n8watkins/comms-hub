package dev.n8builds.commshub.ui.texts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R

/**
 * The message box under a thread: a rounded field that grows to a few lines, with the send button at its end. Typing
 * stops at the 4-part limit ([SmsParts.accept]); near it a small counter says how much is left. With [block] set the
 * field is replaced by the plain reason the number cannot be texted.
 */
@Composable
fun ComposeBox(
    draft: String,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    block: ComposeBlock?,
    modifier: Modifier = Modifier,
) {
    if (block != null) {
        Row(
            modifier = modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(Icons.Outlined.Block, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
            Text(
                stringResource(
                    when (block) {
                        ComposeBlock.OPTED_OUT -> R.string.compose_opted_out
                        ComposeBlock.BLOCKED -> R.string.compose_blocked
                        ComposeBlock.NOT_US_CA -> R.string.compose_not_us
                    },
                ),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        return
    }
    val count = SmsParts.count(draft)
    val canSend = SmsParts.clean(draft).isNotEmpty() && count.fits
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(modifier = Modifier.weight(1f)) {
            TextField(
                value = draft,
                onValueChange = { onDraftChange(SmsParts.accept(draft, it)) },
                placeholder = { Text(stringResource(R.string.compose_hint), style = MaterialTheme.typography.bodyLarge) },
                textStyle = MaterialTheme.typography.bodyLarge,
                maxLines = 5,
                shape = RoundedCornerShape(24.dp),
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    disabledIndicatorColor = Color.Transparent,
                ),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
            )
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (SmsParts.showCounter(count)) {
                Text(
                    stringResource(R.string.compose_left, count.remaining.coerceAtLeast(0)),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (count.remaining <= 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    modifier = Modifier.padding(bottom = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            FilledIconButton(
                onClick = onSend,
                enabled = canSend,
                colors = IconButtonDefaults.filledIconButtonColors(),
                modifier = Modifier.size(52.dp),
            ) {
                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = stringResource(R.string.compose_send))
            }
        }
    }
}

/** The bar at the bottom of a person screen: Call, and the message box while texting is on. */
@Composable
fun PersonBottomBar(
    callButton: @Composable () -> Unit,
    compose: (@Composable () -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            callButton()
            if (compose != null) Box(modifier = Modifier.weight(1f)) { compose() }
        }
    }
}
