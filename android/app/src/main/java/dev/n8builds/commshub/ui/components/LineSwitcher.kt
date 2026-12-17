package dev.n8builds.commshub.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.data.LineVisibility

/** The line tile's size in the top-bar control; the cards draw the same tile at [CARD_TILE_SIZE]. */
val TOP_BAR_TILE_SIZE = 28.dp

/** What the control stands for. */
enum class LineSwitcherMode {
    /** The Keypad's "From" line: a line is always picked, and its last four digits show beside the tile. */
    FROM,

    /** The Calls and Messages filter: "All lines" or one line; a filter glyph stands for All, the tile for a line. */
    FILTER,
}

/**
 * The one line control of the top bar, next to Setup, on the Keypad, Calls and Messages tabs: a rounded pill with
 * the line's tile (or a filter glyph for "All lines"), for [LineSwitcherMode.FROM] the last four digits of its number,
 * and a dropdown mark. Tapping opens a menu of the lines (with "All lines" first for the filter). Draws nothing with
 * fewer than two lines, so a single-line account looks as before.
 *
 * [selectedId] is the line shown: the From line, or the filter's line (null for All). [onSelect] gets the line id, or
 * null for All lines.
 */
@Composable
fun LineSwitcher(
    lines: List<LineInfo>,
    selectedId: String?,
    mode: LineSwitcherMode,
    onSelect: (String?) -> Unit,
    /** Test hook: draw the menu open. */
    expandedInitially: Boolean = false,
) {
    if (!LineVisibility.hasChoice(lines)) return
    var open by remember { mutableStateOf(expandedInitially) }
    val current = lines.firstOrNull { it.id == selectedId }
    val allLines = stringResource(R.string.line_filter_all)
    val description = when {
        mode == LineSwitcherMode.FROM && current != null -> current.numberLast4
            ?.let { stringResource(R.string.line_switcher_from_description, current.name, it) }
            ?: stringResource(R.string.line_switcher_from_description_no_digits, current.name)
        current != null -> stringResource(
            R.string.line_switcher_filter_description,
            current.numberLast4
                ?.let { stringResource(R.string.line_switcher_filter_line_description, current.name, it) }
                ?: current.name,
        )
        else -> stringResource(R.string.line_switcher_filter_description, allLines)
    }
    Box(contentAlignment = Alignment.Center) {
        // The touch target is 48 dp high; the pill inside is 40 dp.
        Box(
            modifier = Modifier
                .heightIn(min = 48.dp)
                .clickable(role = Role.DropdownList, onClick = { open = true })
                .semantics { contentDescription = description },
            contentAlignment = Alignment.Center,
        ) {
            Row(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                    .padding(start = 6.dp, end = 2.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (current != null) {
                    LineTile(current, size = TOP_BAR_TILE_SIZE)
                } else {
                    Box(modifier = Modifier.size(TOP_BAR_TILE_SIZE), contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.FilterList, contentDescription = null, tint = MaterialTheme.colorScheme.onSurface)
                    }
                }
                if (mode == LineSwitcherMode.FROM && current?.numberLast4 != null) {
                    Text(current.numberLast4, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface)
                }
                Icon(Icons.Filled.ArrowDropDown, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (mode == LineSwitcherMode.FILTER) {
                DropdownMenuItem(
                    text = { Text(allLines) },
                    leadingIcon = { Icon(Icons.Outlined.FilterList, contentDescription = null) },
                    trailingIcon = { if (current == null) Icon(Icons.Filled.Check, contentDescription = null) },
                    onClick = {
                        onSelect(null)
                        open = false
                    },
                )
            }
            lines.forEach { line ->
                DropdownMenuItem(
                    text = { Text(line.numberLast4?.let { stringResource(R.string.line_menu_item, line.name, it) } ?: line.name) },
                    leadingIcon = { LineTile(line, size = CARD_TILE_SIZE) },
                    trailingIcon = { if (line.id == current?.id) Icon(Icons.Filled.Check, contentDescription = null) },
                    onClick = {
                        onSelect(line.id)
                        open = false
                    },
                )
            }
        }
    }
}
