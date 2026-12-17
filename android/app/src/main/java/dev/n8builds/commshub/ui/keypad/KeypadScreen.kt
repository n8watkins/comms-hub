package dev.n8builds.commshub.ui.keypad

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Backspace
import androidx.compose.material.icons.filled.Call
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.data.LineVisibility
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.theme.LocalCallColors

/**
 * The Keypad tab: the number being typed in large type, a keypad of pill keys with the letters under
 * the digits, and a green Call button. The number is formatted as it is typed and shrinks only when
 * it gets long. With two or more lines the line it will go out from is the top bar's line control; with one line
 * "From your business number" stays under the number.
 */
@Composable
fun KeypadScreen(
    chrome: TabChrome,
    callerIdNumber: String?,
    dialed: String,
    onDialedChange: (String) -> Unit,
    onCall: () -> Unit,
    /** Up to three people from the recent calls, above the number; tapping one fills the dial pad. */
    suggestions: List<KeypadSuggestion> = emptyList(),
    /**
     * The account's business lines. With two or more, the top bar's line control (in [chrome]) says which number the
     * call goes out from; with fewer, the number area names the business number instead.
     */
    lines: List<LineInfo> = emptyList(),
) {
    val lineControlShown = LineVisibility.hasChoice(lines)
    Scaffold(
        topBar = chrome.topBar,
        bottomBar = chrome.bottomBar,
        snackbarHost = chrome.snackbarHost,
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        // The keypad sheet, as in the phone's own dialer: a lighter surface with darker keys on it.
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
            modifier = Modifier.fillMaxSize().padding(padding).padding(top = 8.dp),
        ) {
            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                // Everything that is not a key has a known height; the keys take what is left (down to 44 dp), and the
                // number area takes any spare on a tall phone. Nothing scrolls: the sheet is sized to the screen.
                val suggestionsHeight = if (suggestions.isEmpty()) 0.dp else SUGGESTIONS_HEIGHT
                val keyHeight = ((maxHeight - FIXED_HEIGHT - suggestionsHeight - NUMBER_AREA_MIN) / 4).coerceIn(44.dp, 76.dp)
                Column(
                    modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Spacer(Modifier.height(8.dp))
                    if (suggestions.isNotEmpty()) {
                        SuggestionRow(suggestions, onPick = { onDialedChange(it.number) })
                    }
                    NumberDisplay(
                        dialed = dialed,
                        callerIdNumber = callerIdNumber,
                        showFromBusiness = !lineControlShown,
                        maxFontSize = 48.sp,
                        modifier = Modifier.weight(1f),
                        onBackspace = { onDialedChange(dialed.dropLast(1)) },
                        onClear = { onDialedChange("") },
                    )
                    PillKeypad(
                        keyHeight = keyHeight,
                        onKey = { key -> if (dialed.length < MAX_DIAL_LENGTH) onDialedChange(dialed + key) },
                    )
                    Spacer(Modifier.height(8.dp))
                    CallButton(enabled = dialed.isNotEmpty(), onClick = onCall)
                    Spacer(Modifier.height(12.dp))
                }
            }
        }
    }
}

/** The suggestion chips: 48 dp tall, with 8 dp under them. */
private val SUGGESTIONS_HEIGHT = 48.dp + 6.dp

/** Up to three people from the recent calls as pills above the number; a tap puts the number on the dial pad. */
@Composable
private fun SuggestionRow(suggestions: List<KeypadSuggestion>, onPick: (KeypadSuggestion) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        suggestions.forEach { person ->
            val letter = person.name.trim().firstOrNull { it.isLetter() }?.uppercaseChar()?.toString().orEmpty()
            val description = stringResource(R.string.keypad_suggestion_action, person.name)
            Surface(
                onClick = { onPick(person) },
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surfaceContainerLowest,
                modifier = Modifier.weight(1f).heightIn(min = 44.dp).semantics { contentDescription = description },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier.size(28.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(letter, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onPrimaryContainer)
                    }
                    Text(
                        person.label,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

private val NUMBER_AREA_MIN = 72.dp
private val CALL_HEIGHT = 56.dp
private val KEY_GAP = 8.dp

/** Everything on the sheet that is not a key: padding, the number area, the gaps, the Call button. */
private val FIXED_HEIGHT = 8.dp + KEY_GAP * 3 + 8.dp + CALL_HEIGHT + 12.dp

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun NumberDisplay(
    dialed: String,
    callerIdNumber: String?,
    showFromBusiness: Boolean,
    maxFontSize: TextUnit,
    modifier: Modifier,
    onBackspace: () -> Unit,
    onClear: () -> Unit,
) {
    Column(
        modifier = modifier.fillMaxWidth().heightIn(min = NUMBER_AREA_MIN),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Spacer(Modifier.size(48.dp))
            if (dialed.isEmpty()) {
                Text(
                    text = stringResource(R.string.home_dial_hint),
                    style = MaterialTheme.typography.headlineSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            } else {
                // Display-size type that steps down only when the number no longer fits on one line.
                val onSurface = MaterialTheme.colorScheme.onSurface
                BasicText(
                    text = PhoneNumbers.formatAsTyped(dialed),
                    style = MaterialTheme.typography.displayMedium.copy(
                        color = onSurface,
                        textAlign = TextAlign.Center,
                        fontWeight = FontWeight.Normal,
                    ),
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.StartEllipsis,
                    autoSize = TextAutoSize.StepBased(minFontSize = 24.sp, maxFontSize = maxFontSize, stepSize = 2.sp),
                    modifier = Modifier.weight(1f),
                )
            }
            Box(modifier = Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                if (dialed.isNotEmpty()) {
                    val description = stringResource(R.string.home_backspace)
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .combinedClickable(
                                role = Role.Button,
                                onClickLabel = description,
                                onClick = onBackspace,
                                onLongClick = onClear,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.AutoMirrored.Outlined.Backspace,
                            contentDescription = description,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(28.dp),
                        )
                    }
                }
            }
        }
        if (showFromBusiness) {
            Text(
                text = callerIdNumber
                    ?.let { stringResource(R.string.keypad_from_business_number, PhoneNumbers.formatForDisplay(it)) }
                    ?: stringResource(R.string.keypad_from_business),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

private data class Key(val digit: Char, val letters: String)

private val KEYS = listOf(
    listOf(Key('1', ""), Key('2', "ABC"), Key('3', "DEF")),
    listOf(Key('4', "GHI"), Key('5', "JKL"), Key('6', "MNO")),
    listOf(Key('7', "PQRS"), Key('8', "TUV"), Key('9', "WXYZ")),
    listOf(Key('*', ""), Key('0', "+"), Key('#', "")),
)

/** Twelve pill keys with the letters under the digits; a long press on 0 types `+`. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PillKeypad(keyHeight: Dp, onKey: (Char) -> Unit) {
    val haptics = LocalHapticFeedback.current
    Column(
        modifier = Modifier.fillMaxWidth().widthIn(max = 420.dp),
        verticalArrangement = Arrangement.spacedBy(KEY_GAP),
    ) {
        KEYS.forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(KEY_GAP)) {
                row.forEach { key ->
                    val label = if (key.letters.isEmpty()) key.digit.toString() else "${key.digit} ${key.letters}"
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surfaceContainerLowest,
                        modifier = Modifier
                            .weight(1f)
                            .height(keyHeight)
                            .clip(CircleShape)
                            .semantics { contentDescription = label }
                            .combinedClickable(
                                role = Role.Button,
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onKey(key.digit)
                                },
                                onLongClick = if (key.digit == '0') {
                                    {
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                        onKey('+')
                                    }
                                } else {
                                    null
                                },
                            ),
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text(
                                text = key.digit.toString(),
                                style = MaterialTheme.typography.headlineLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            // Every key keeps the letters line, so the digits sit at the same height (1, * and # included).
                            // On a very short phone the keys are too low for it, so the letters are left off.
                            if (keyHeight >= LETTERS_MIN_KEY_HEIGHT) {
                                Text(
                                    text = key.letters.ifEmpty { " " },
                                    style = MaterialTheme.typography.labelMedium,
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

/** The green pill with a phone and "Call"; dimmed until there is a number. */
@Composable
private fun CallButton(enabled: Boolean, onClick: () -> Unit) {
    val colors = LocalCallColors.current
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        color = if (enabled) colors.answer else MaterialTheme.colorScheme.surfaceContainerHighest,
        contentColor = if (enabled) colors.onAnswer else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f),
        modifier = Modifier.heightIn(min = CALL_HEIGHT).widthIn(min = 160.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 28.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
        ) {
            Icon(Icons.Filled.Call, contentDescription = null, modifier = Modifier.size(28.dp))
            Text(stringResource(R.string.home_call), style = MaterialTheme.typography.titleLarge)
        }
    }
}

private val LETTERS_MIN_KEY_HEIGHT = 56.dp

private const val MAX_DIAL_LENGTH = 20
