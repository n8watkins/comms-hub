package dev.n8builds.commshub.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.dialer.LocalStartCallOnLine

/** Corner radius of the list cards, shared by calls, voicemail and contacts so they read as one app. */
val ListCardShape = RoundedCornerShape(20.dp)

/** The gap between two cards of a list. */
private val CardGap = 6.dp

/**
 * One rounded card of a list: a round [leading] avatar, the [content] lines, and a [trailing] action
 * (usually [CallIconButton]). The card is a button when [onClick] is set.
 */
@Composable
fun CardRow(
    leading: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
    /** Full-width content under the avatar, text and action row (the Confirm and Decline buttons of a hold). */
    footer: (@Composable ColumnScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val body: @Composable () -> Unit = {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 6.dp, top = 12.dp, bottom = 12.dp),
                // Avatar and call button sit beside the first two lines, not in the middle of a tall card.
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Box(modifier = Modifier.padding(top = 2.dp)) { leading() }
                Column(
                    modifier = Modifier.weight(1f).heightIn(min = 52.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                    content = content,
                )
                Box(modifier = Modifier.padding(top = 2.dp)) { trailing() }
            }
            footer?.invoke(this)
        }
    }
    val outer = modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = CardGap / 2)
    if (onClick != null) {
        Surface(
            onClick = onClick,
            shape = ListCardShape,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = outer,
            content = body,
        )
    } else {
        Surface(
            shape = ListCardShape,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = outer,
            content = body,
        )
    }
}

/** The avatar of a card: a round 48 dp disc holding a letter ([AvatarLetter]) or an icon ([AvatarIcon]). */
@Composable
fun AvatarDisc(
    container: Color,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Box(
        modifier = modifier.size(48.dp).background(container, CircleShape),
        contentAlignment = Alignment.Center,
    ) { content() }
}

@Composable
fun AvatarLetter(letter: String) {
    val (container, onContainer) = avatarColors(letter)
    AvatarDisc(container) {
        Text(letter, style = MaterialTheme.typography.titleLarge, color = onContainer)
    }
}

@Composable
fun AvatarIcon(icon: ImageVector, tinted: Boolean = false) {
    val scheme = MaterialTheme.colorScheme
    AvatarDisc(if (tinted) scheme.primaryContainer else scheme.surfaceContainerHighest) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (tinted) scheme.onPrimaryContainer else scheme.onSurfaceVariant,
            modifier = Modifier.size(26.dp),
        )
    }
}

/** A stable color per letter, so the same contact always gets the same avatar. */
@Composable
private fun avatarColors(letter: String): Pair<Color, Color> {
    val s = MaterialTheme.colorScheme
    return when ((letter.firstOrNull()?.code ?: 0) % 3) {
        0 -> s.primaryContainer to s.onPrimaryContainer
        1 -> s.tertiaryContainer to s.onTertiaryContainer
        else -> s.secondaryContainer to s.onSecondaryContainer
    }
}

/**
 * The call button at the right of a card. Starts the call through [LocalStartCall], so the same checks
 * run as for the keypad (emergency numbers, microphone, login).
 */
@Composable
fun CallIconButton(number: String?, label: String, line: LineInfo? = null) {
    val startCall = LocalStartCall.current
    val startCallOnLine = LocalStartCallOnLine.current
    if (number == null) {
        // Keeps the text column the same width on rows whose number was withheld.
        Box(modifier = Modifier.size(48.dp))
        return
    }
    // A call back goes out on the line the original call came in on; without a line it uses the "From" pick.
    IconButton(onClick = { if (line != null) startCallOnLine(number, line.id) else startCall(number) }, modifier = Modifier.size(48.dp)) {
        Icon(
            Icons.Outlined.Call,
            contentDescription = stringResource(R.string.call_number_action, label),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(26.dp),
        )
    }
}

/** A day or section heading above a group of cards. */
@Composable
fun SectionHeading(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleMedium,
        color = MaterialTheme.colorScheme.primary,
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 24.dp, end = 16.dp, top = 20.dp, bottom = 8.dp),
    )
}
