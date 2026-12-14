package dev.n8builds.commshub.ui.keypad

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.ui.components.LineTile

/**
 * "Call from": every line of the account as a choice, the picked one marked, so the owner decides which number the
 * other person sees before pressing Call. Shown by the keypad only while the account has two or more lines.
 *
 * Each choice is its line's icon, name and the last four digits of its number. The choices are plain buttons the
 * screen reader announces as selected or not, so the pick never depends on color alone.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FromLinePicker(
    lines: List<LineInfo>,
    selected: LineInfo?,
    onPick: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = stringResource(R.string.line_from_label),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 4.dp),
        )
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            maxItemsInEachRow = 2,
        ) {
            lines.forEach { line ->
                FromLineChoice(line, picked = line.id == selected?.id, onPick = { onPick(line.id) }, modifier = Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun FromLineChoice(line: LineInfo, picked: Boolean, onPick: () -> Unit, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val description = line.numberLast4
        ?.let { stringResource(R.string.line_from_option_description, line.name, it) }
        ?: line.name
    Surface(
        onClick = onPick,
        shape = RoundedCornerShape(16.dp),
        color = if (picked) scheme.primaryContainer else scheme.surfaceContainerLowest,
        border = BorderStroke(if (picked) 2.dp else 1.dp, if (picked) scheme.primary else scheme.outlineVariant),
        modifier = modifier
            .heightIn(min = 52.dp)
            .semantics {
                role = Role.RadioButton
                this.selected = picked
                contentDescription = description
            },
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            LineTile(line, size = 28.dp)
            Column {
                Text(
                    text = line.name,
                    style = MaterialTheme.typography.labelLarge,
                    color = if (picked) scheme.onPrimaryContainer else scheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                line.numberLast4?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (picked) scheme.onPrimaryContainer else scheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}
