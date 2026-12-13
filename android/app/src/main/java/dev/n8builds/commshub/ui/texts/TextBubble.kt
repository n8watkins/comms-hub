package dev.n8builds.commshub.ui.texts

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R

/** The bubble shapes of the call thread (CallDetailScreen): the owner's side on the right with its tail at the bottom right. */
private val MineShape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 4.dp)
private val TheirsShape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 4.dp, bottomEnd = 18.dp)

/**
 * One text as a chat bubble, in the call thread's style: the person's on the left, the owner's on the right. Under it,
 * the time, and for the owner's text its state when [showLabel] (always for a problem). A text that did not go out
 * has an error outline and is a button: [onTap] retries it. The words are plain, selectable text with their line breaks.
 */
@Composable
fun TextBubble(
    words: String,
    outgoing: Boolean,
    who: String,
    time: String?,
    label: SendLabel?,
    showLabel: Boolean,
    detail: FailureDetail?,
    pictures: Int,
    maxWidth: Dp,
    onTap: (() -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    val failed = label == SendLabel.NOT_SENT || label == SendLabel.NOT_DELIVERED
    val labelText = label?.takeIf { showLabel || failed }?.let { labelText(it) }
    val detailText = when (detail) {
        null -> null
        FailureDetail.Offline -> stringResource(R.string.text_not_sent_offline)
        is FailureDetail.Server -> detail.message
    }
    val picturesText = if (pictures > 0) pluralStringResource(R.plurals.text_pictures, pictures, pictures) else null
    val spoken = buildString {
        append(if (outgoing) stringResource(R.string.text_from_you, words) else stringResource(R.string.text_from_them, who, words))
        picturesText?.let { append(". ").append(it) }
        time?.let { append(". ").append(it) }
        labelText?.let { append(". ").append(it) }
        detailText?.let { append(" ").append(it) }
    }
    val actionLabel = stringResource(if (label == SendLabel.NOT_DELIVERED) R.string.text_send_again_action else R.string.text_retry_action)

    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 3.dp),
        horizontalAlignment = if (outgoing) Alignment.End else Alignment.Start,
    ) {
        val bubble: @Composable () -> Unit = {
            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (picturesText != null) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Outlined.Image, contentDescription = null, modifier = Modifier.size(16.dp))
                        Text(picturesText, style = MaterialTheme.typography.labelMedium)
                    }
                }
                if (words.isNotEmpty()) {
                    Text(words, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Start)
                }
            }
        }
        val semantics = Modifier.clearAndSetSemantics {
            contentDescription = spoken
            if (failed && onTap != null) onClick(label = actionLabel) { onTap(); true }
        }
        if (failed && onTap != null) {
            Surface(
                onClick = onTap,
                shape = if (outgoing) MineShape else TheirsShape,
                color = colors.surfaceContainerHigh,
                contentColor = colors.onSurface,
                border = BorderStroke(1.dp, colors.error),
                modifier = Modifier.widthIn(max = maxWidth).then(semantics),
                content = bubble,
            )
        } else {
            Surface(
                shape = if (outgoing) MineShape else TheirsShape,
                color = if (outgoing) colors.primaryContainer else colors.surfaceContainerHighest,
                contentColor = if (outgoing) colors.onPrimaryContainer else colors.onSurface,
                modifier = Modifier.widthIn(max = maxWidth).then(semantics),
            ) { SelectionContainer { bubble() } }
        }
        val meta = listOfNotNull(time, labelText.takeIf { !failed }).joinToString(" · ")
        if (meta.isNotEmpty() && !failed) {
            Text(
                meta,
                style = MaterialTheme.typography.labelSmall,
                color = colors.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp).clearAndSetSemantics {},
            )
        }
        if (failed && labelText != null) {
            Row(
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp).clearAndSetSemantics {},
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = colors.error, modifier = Modifier.size(14.dp))
                Text(labelText, style = MaterialTheme.typography.labelMedium, color = colors.error)
            }
            if (detailText != null) {
                Text(
                    detailText,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.onSurfaceVariant,
                    textAlign = if (outgoing) TextAlign.End else TextAlign.Start,
                    modifier = Modifier.widthIn(max = maxWidth).padding(horizontal = 6.dp).clearAndSetSemantics {},
                )
            }
        }
    }
}

@Composable
private fun labelText(label: SendLabel): String = stringResource(
    when (label) {
        SendLabel.SENDING -> R.string.text_status_sending
        SendLabel.SENT -> R.string.text_status_sent
        SendLabel.DELIVERED -> R.string.text_status_delivered
        SendLabel.UNCONFIRMED -> R.string.text_status_unconfirmed
        SendLabel.NOT_SENT -> R.string.text_not_sent
        SendLabel.NOT_DELIVERED -> R.string.text_not_delivered
    },
)
