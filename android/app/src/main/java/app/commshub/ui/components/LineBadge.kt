package app.commshub.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.commshub.R
import app.commshub.data.LineInfo
import app.commshub.data.LineVisibility

/**
 * The lines the app knows of. Every screen reads it to decide whether a line is worth showing ([LineVisibility]):
 * with none or one line known nothing line-related is drawn, so a single-line account looks exactly as before.
 */
val LocalLines = compositionLocalOf<List<LineInfo>> { emptyList() }

/** The words a screen reader says for a line: its name, then the last four digits of its number. */
@Composable
fun lineDescription(line: LineInfo): String = line.numberLast4
    ?.let { stringResource(R.string.line_badge_description, line.name, it) }
    ?: stringResource(R.string.line_badge_description_no_digits, line.name)

/** The line's description for a card's spoken text, or null while the line is not shown. */
@Composable
fun shownLineDescription(line: LineInfo?): String? =
    line?.takeIf { LineVisibility.show(it, LocalLines.current) }?.let { lineDescription(it) }

/**
 * The line's tile, drawn at [size]: its icon, or for a line without one (or whose icon this build does not have) the
 * first letter of its name on a plain tile.
 * The top-bar control (28 dp) and the cards (24 dp) draw the same tile, only the size differs.
 */
@Composable
fun LineTile(line: LineInfo, modifier: Modifier = Modifier, size: Dp = 20.dp) {
    val shape = RoundedCornerShape(size / 5)
    val context = LocalContext.current
    val icon = remember(line.icon) { line.icon?.let { LineIcons.tile(context, it) }?.asImageBitmap() }
    if (icon != null) {
        Image(
            bitmap = icon,
            contentDescription = null,
            modifier = modifier.size(size).clip(shape),
            filterQuality = FilterQuality.Medium,
        )
    } else {
        Box(
            modifier = modifier.size(size).clip(shape).background(MaterialTheme.colorScheme.secondaryContainer),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = line.name.trim().firstOrNull()?.uppercaseChar()?.toString().orEmpty(),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
            )
        }
    }
}

/**
 * The line's tile alone, 24 dp, for the end of the name row on a card (calls, messages, meetings). Draws nothing unless
 * the app knows of two or more lines and the item has one ([LineVisibility.show]). The card's spoken text names the line.
 */
@Composable
fun LineMark(line: LineInfo?, modifier: Modifier = Modifier) {
    if (line == null || !LineVisibility.show(line, LocalLines.current)) return
    LineTile(line, modifier = modifier, size = CARD_TILE_SIZE)
}

/** The line tile's size on a card; the top-bar control draws the same tile at [TOP_BAR_TILE_SIZE]. */
val CARD_TILE_SIZE = 24.dp

/**
 * The full label of a line: its tile, name and the last four digits of its number. The call detail screen has the
 * room for it; lists use [LineMark] instead. Draws nothing unless the app knows of two or more lines and the item has
 * one ([LineVisibility.show]).
 */
@Composable
fun LineBadge(line: LineInfo?, modifier: Modifier = Modifier) {
    if (line == null || !LineVisibility.show(line, LocalLines.current)) return
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        LineTile(line, size = CARD_TILE_SIZE)
        Text(
            text = listOfNotNull(line.name, line.numberLast4).joinToString(" "),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
