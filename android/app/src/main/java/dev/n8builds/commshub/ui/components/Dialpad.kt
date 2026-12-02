package dev.n8builds.commshub.ui.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private data class Key(val digit: Char, val letters: String)

private val keys = listOf(
    listOf(Key('1', ""), Key('2', "ABC"), Key('3', "DEF")),
    listOf(Key('4', "GHI"), Key('5', "JKL"), Key('6', "MNO")),
    listOf(Key('7', "PQRS"), Key('8', "TUV"), Key('9', "WXYZ")),
    listOf(Key('*', ""), Key('0', "+"), Key('#', "")),
)

/**
 * A phone keypad with 12 round keys.
 *
 * Long-pressing 0 types `+` when [allowPlus] is set (for international numbers);
 * during a call the keypad sends tones and `+` is not a tone.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Dialpad(
    onKey: (Char) -> Unit,
    modifier: Modifier = Modifier,
    allowPlus: Boolean = true,
    keySize: Dp = 72.dp,
) {
    val haptics = LocalHapticFeedback.current
    Column(
        modifier = modifier.widthIn(max = 360.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        keys.forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                row.forEach { key ->
                    val label = if (key.letters.isEmpty()) key.digit.toString() else "${key.digit} ${key.letters}"
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surfaceContainerHigh,
                        modifier = Modifier
                            .size(keySize)
                            .clip(CircleShape)
                            .semantics { contentDescription = label }
                            .combinedClickable(
                                role = Role.Button,
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onKey(key.digit)
                                },
                                onLongClick = if (allowPlus && key.digit == '0') {
                                    {
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                        onKey('+')
                                    }
                                } else {
                                    null
                                },
                            ),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(
                                    text = key.digit.toString(),
                                    style = MaterialTheme.typography.headlineMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                if (key.letters.isNotEmpty() && (allowPlus || key.digit != '0')) {
                                    Text(
                                        text = key.letters,
                                        fontSize = 10.sp,
                                        letterSpacing = 1.5.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
