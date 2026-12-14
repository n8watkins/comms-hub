package dev.n8builds.commshub.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.annotation.DrawableRes
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineIconSet
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.data.LineVisibility

/**
 * The lines the app knows of. Every screen reads it to decide whether a line is worth showing ([LineVisibility]):
 * with none or one line known nothing line-related is drawn, so a single-line account looks exactly as before.
 */
val LocalLines = compositionLocalOf<List<LineInfo>> { emptyList() }

@DrawableRes
fun lineIconRes(icon: LineIconSet): Int = when (icon) {
    LineIconSet.N8 -> R.drawable.line_icon_n8
    LineIconSet.TFP -> R.drawable.line_icon_tfp
}

/** The words a screen reader says for a line: its name, then the last four digits of its number. */
@Composable
fun lineDescription(line: LineInfo): String = line.numberLast4
    ?.let { stringResource(R.string.line_badge_description, line.name, it) }
    ?: stringResource(R.string.line_badge_description_no_digits, line.name)

/** The line's description for a card's spoken text, or null while the line is not shown. */
@Composable
fun shownLineDescription(line: LineInfo?): String? =
    line?.takeIf { LineVisibility.show(it, LocalLines.current) }?.let { lineDescription(it) }

/** The line's tile, drawn at [size]. A line without a tile of its own draws nothing: its name is shown instead. */
@Composable
fun LineTile(line: LineInfo, modifier: Modifier = Modifier, size: Dp = 20.dp) {
    val icon = line.icon ?: return
    Image(
        painter = painterResource(lineIconRes(icon)),
        contentDescription = null,
        modifier = modifier.size(size).clip(RoundedCornerShape(size / 5)),
    )
}

/**
 * A line's small icon with the last four digits of its number, for a call, a message or a meeting. Draws nothing
 * unless the app knows of two or more lines and the item has one ([LineVisibility.show]). A line with no tile shows
 * its name in a quiet chip instead.
 */
@Composable
fun LineBadge(line: LineInfo?, modifier: Modifier = Modifier) {
    if (line == null || !LineVisibility.show(line, LocalLines.current)) return
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (line.icon != null) {
            LineTile(line)
            Text(
                text = line.numberLast4 ?: line.name,
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
        } else {
            Text(
                text = listOfNotNull(line.name, line.numberLast4).joinToString(" "),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(MaterialTheme.colorScheme.secondaryContainer)
                    .padding(horizontal = 6.dp, vertical = 1.dp),
            )
        }
    }
}
