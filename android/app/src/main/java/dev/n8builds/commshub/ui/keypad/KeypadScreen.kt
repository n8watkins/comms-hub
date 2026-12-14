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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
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
 * it gets long. "From your business number" stays under it.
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
    /** The account's business lines. With two or more, a "From" picker sits under the number; with fewer, nothing shows. */
    lines: List<LineInfo> = emptyList(),
    fromLine: LineInfo? = null,
    onPickLine: (String) -> Unit = {},
) {
    val showPicker = LineVisibility.hasChoice(lines)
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
                val keyHeight = keyHeightFor(maxHeight)
                // Spare height on a tall phone goes to the number area, so the keys keep pill proportions.
                val suggestionsHeight = if (suggestions.isEmpty()) 0.dp else SUGGESTIONS_HEIGHT
                val pickerHeight = if (showPicker) PICKER_HEIGHT else 0.dp
                val spare = (maxHeight - FIXED_HEIGHT - suggestionsHeight - pickerHeight - keyHeight * 4).coerceAtLeast(0.dp)
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 12.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Spacer(Modifier.height(12.dp))
                    if (suggestions.isNotEmpty()) {
                        SuggestionRow(suggestions, onPick = { onDialedChange(it.number) })
                    }
                    NumberDisplay(
                        dialed = dialed,
                        // With a picker, its selected line says which number the call goes out from.
                        callerIdNumber = callerIdNumber,
                        showFromBusiness = !showPicker,
                        minHeight = NUMBER_AREA_HEIGHT + spare,
                        onBackspace = { onDialedChange(dialed.dropLast(1)) },
                        onClear = { onDialedChange("") },
                    )
                    if (showPicker) {
                        FromLinePicker(lines, fromLine, onPickLine, modifier = Modifier.widthIn(max = 420.dp))
                    }
                    Spacer(Modifier.height(8.dp))
                    PillKeypad(
                        keyHeight = keyHeight,
                        onKey = { key -> if (dialed.length < MAX_DIAL_LENGTH) onDialedChange(dialed + key) },
                    )
                    Spacer(Modifier.height(16.dp))
                    CallButton(enabled = dialed.isNotEmpty(), onClick = onCall)
                    Spacer(Modifier.height(16.dp))
                }
            }
        }
    }
}

/** Keys shrink to fit short screens (never below a comfortable 52 dp) and stop growing at 72 dp. */
private fun keyHeightFor(available: Dp): Dp = ((available - FIXED_HEIGHT) / 4).coerceIn(52.dp, 72.dp)

/** The suggestion chips: 48 dp tall, with 8 dp under them. */
private val SUGGESTIONS_HEIGHT = 56.dp

/** Up to three people from the recent calls as pills above the number; a tap puts the number on the dial pad. */
@Composable
private fun SuggestionRow(suggestions: List<KeypadSuggestion>, onPick: (KeypadSuggestion) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        suggestions.forEach { person ->
            val letter = person.name.trim().firstOrNull { it.isLetter() }?.uppercaseChar()?.toString().orEmpty()
            val description = stringResource(R.string.keypad_suggestion_action, person.name)
            Surface(
                onClick = { onPick(person) },
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surfaceContainerLowest,
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics { contentDescription = description },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier.size(32.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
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

private val NUMBER_AREA_HEIGHT = 112.dp
private val CALL_HEIGHT = 60.dp
private val KEY_GAP = 8.dp

/** The "From" picker: its label, one row of choices and the gap under it. */
private val PICKER_HEIGHT = 20.dp + 52.dp + 6.dp

/** Everything on the sheet that is not a key: padding, the number area, the gaps, the Call button. */
private val FIXED_HEIGHT = 12.dp + NUMBER_AREA_HEIGHT + 8.dp + KEY_GAP * 3 + 16.dp + CALL_HEIGHT + 16.dp

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun NumberDisplay(
    dialed: String,
    callerIdNumber: String?,
    showFromBusiness: Boolean,
    minHeight: Dp,
    onBackspace: () -> Unit,
    onClear: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().heightIn(min = minHeight),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp),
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
                    autoSize = TextAutoSize.StepBased(minFontSize = 24.sp, maxFontSize = 48.sp, stepSize = 2.sp),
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

private const val MAX_DIAL_LENGTH = 20
