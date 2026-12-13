package dev.n8builds.commshub.ui.settings

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.ui.theme.LocalCallColors
import kotlinx.coroutines.delay

/*
 * The compact rows every Settings screen is built from: grouped cards whose rows are divided by thin lines, a small
 * caption above each card, and the current value under a row's title in the accent color.
 */

/** The test tag of a row's [Setting] wrapper: "setting:" and the keys, comma separated. */
const val SETTING_TAG_PREFIX = "setting:"

fun settingTag(keys: Collection<SettingKey>): String = SETTING_TAG_PREFIX + keys.joinToString(",") { it.name }

/** Space between the edge of a card and its text, shared by rows, captions and dividers so they line up. */
private val RowInset = 20.dp

/**
 * Wraps the row (or rows) of one or more [SettingKey]s on a category screen. Search opens the screen with [highlight]
 * set: the matching row scrolls into view and its background glows once, then fades.
 */
@Composable
fun Setting(vararg keys: SettingKey, highlight: SettingKey?, content: @Composable () -> Unit) {
    val on = highlight != null && highlight in keys
    val requester = remember { BringIntoViewRequester() }
    val glow = remember { Animatable(if (on) 1f else 0f) }
    LaunchedEffect(on) {
        if (!on) return@LaunchedEffect
        // Let the screen lay out first, so the row is where it will stay.
        delay(150)
        requester.bringIntoView()
        glow.snapTo(1f)
        delay(900)
        glow.animateTo(0f, tween(durationMillis = 1200))
    }
    val tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.16f * glow.value)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .testTag(settingTag(keys.toList()))
            .bringIntoViewRequester(requester)
            .background(tint),
    ) {
        Column { content() }
    }
}

/** A small caption above a card, lined up with the text of the card's rows ([inset] from the screen's edge). */
@Composable
fun SettingsGroupHeading(text: String, inset: Dp = 16.dp + RowInset) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(start = inset, end = 24.dp, top = 16.dp, bottom = 6.dp),
    )
}

/** A short sentence at the top of a screen, explaining it. */
@Composable
fun SettingsIntro(text: String, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = color,
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp + RowInset, end = 24.dp, top = 4.dp, bottom = 10.dp),
    )
}

/** A rounded card holding a group of rows; put [SettingsDivider] between them. */
@Composable
fun SettingsCard(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(
        shape = ListCardShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp),
    ) {
        Column { content() }
    }
}

/** The thin line between two rows of a card. */
@Composable
fun SettingsDivider() {
    HorizontalDivider(
        thickness = 1.dp,
        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
        modifier = Modifier.padding(horizontal = RowInset),
    )
}

/**
 * One row: a title, its current [value] in [valueColor] (the accent color unless it means something else), and a
 * gray [body] when the row needs explaining. With [onClick] the whole row is the target; [chevron] says it opens
 * something. [trailing] sits at the end, such as a switch.
 */
@Composable
fun SettingsItem(
    title: String,
    modifier: Modifier = Modifier,
    value: String? = null,
    valueColor: Color = MaterialTheme.colorScheme.primary,
    body: String? = null,
    titleColor: Color = MaterialTheme.colorScheme.onSurface,
    onClick: (() -> Unit)? = null,
    onClickLabel: String? = null,
    enabled: Boolean = true,
    chevron: Boolean = false,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(enabled = enabled, onClickLabel = onClickLabel, role = Role.Button, onClick = onClick) else Modifier)
            .heightIn(min = 56.dp)
            .padding(horizontal = RowInset, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ItemText(title, value, valueColor, body, titleColor, Modifier.weight(1f))
        trailing?.invoke(this)
        if (chevron) {
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/** A setting that is on or off; the whole row toggles it. [working] shows a spinner while the change is being saved. */
@Composable
fun SettingsSwitchItem(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    value: String? = null,
    valueColor: Color = MaterialTheme.colorScheme.primary,
    body: String? = null,
    enabled: Boolean = true,
    working: Boolean = false,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onCheckedChange)
            .heightIn(min = 56.dp)
            .padding(horizontal = RowInset, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ItemText(title, value, valueColor, body, MaterialTheme.colorScheme.onSurface, Modifier.weight(1f))
        SwitchOrSpinner(checked = checked, enabled = enabled, working = working)
    }
}

/** A switch that only shows the state (its row takes the tap), or a spinner in its place while a change is saved. */
@Composable
fun SwitchOrSpinner(checked: Boolean, enabled: Boolean, working: Boolean) {
    // The spinner takes the switch's place at the switch's size, so the row does not jump.
    Box(contentAlignment = Alignment.Center, modifier = Modifier.size(width = 52.dp, height = 32.dp)) {
        if (working) {
            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
        } else {
            Switch(checked = checked, onCheckedChange = null, enabled = enabled)
        }
    }
}

@Composable
private fun ItemText(title: String, value: String?, valueColor: Color, body: String?, titleColor: Color, modifier: Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, style = MaterialTheme.typography.bodyLarge, color = titleColor)
        if (!value.isNullOrBlank()) Text(value, style = MaterialTheme.typography.bodyMedium, color = valueColor)
        if (!body.isNullOrBlank()) Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

data class RequirementCopy(
    val title: Int,
    val body: Int,
    val action: Int,
)

fun copyFor(requirement: Requirement): RequirementCopy = when (requirement) {
    Requirement.NOTIFICATIONS -> RequirementCopy(R.string.setup_notifications_title, R.string.setup_notifications_body, R.string.setup_allow)
    Requirement.MICROPHONE -> RequirementCopy(R.string.setup_microphone_title, R.string.setup_microphone_body, R.string.setup_allow)
    Requirement.FULL_SCREEN -> RequirementCopy(R.string.setup_full_screen_title, R.string.setup_full_screen_body, R.string.setup_open_settings)
    Requirement.BLUETOOTH -> RequirementCopy(R.string.setup_bluetooth_title, R.string.setup_bluetooth_body, R.string.setup_allow)
    Requirement.BATTERY -> RequirementCopy(R.string.setup_battery_title, R.string.setup_battery_body, R.string.setup_battery_action)
}

/** The search key of each requirement row. */
fun keyFor(requirement: Requirement): SettingKey = when (requirement) {
    Requirement.NOTIFICATIONS -> SettingKey.NOTIFICATIONS
    Requirement.MICROPHONE -> SettingKey.MICROPHONE
    Requirement.FULL_SCREEN -> SettingKey.FULL_SCREEN
    Requirement.BLUETOOTH -> SettingKey.BLUETOOTH
    Requirement.BATTERY -> SettingKey.BATTERY
}

/**
 * One thing Android must allow. Allowed: the title and "Allowed" in green, nothing more. Not allowed: the status in
 * amber (or gray when optional), the reason in gray, and the whole row opens the fix, named by [action].
 */
@Composable
fun RequirementRow(
    title: String,
    body: String,
    satisfied: Boolean,
    optional: Boolean,
    action: String?,
    onAction: () -> Unit,
) {
    val colors = LocalCallColors.current
    if (satisfied) {
        SettingsItem(title = title, value = stringResource(R.string.setup_done), valueColor = colors.connected)
        return
    }
    SettingsItem(
        title = title,
        value = stringResource(
            when {
                action == null -> R.string.setup_status_missing
                optional -> R.string.setup_status_optional
                else -> R.string.setup_status_needed
            },
        ),
        valueColor = if (optional) MaterialTheme.colorScheme.onSurfaceVariant else colors.connecting,
        body = body,
        onClick = if (action != null) onAction else null,
        onClickLabel = action,
        chevron = action != null,
    )
}

/** A label and its value, as text only. */
@Composable
fun InfoRow(label: String, value: String) {
    SettingsItem(title = label, value = value)
}
