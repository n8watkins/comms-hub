package dev.n8builds.commshub.ui.settings

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BatteryAlert
import androidx.compose.material.icons.outlined.Bluetooth
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Fullscreen
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material3.FilledTonalButton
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.ui.theme.LocalCallColors
import kotlinx.coroutines.delay

/** The test tag of a row's [Setting] wrapper: "setting:" and the keys, comma separated. */
const val SETTING_TAG_PREFIX = "setting:"

fun settingTag(keys: Collection<SettingKey>): String = SETTING_TAG_PREFIX + keys.joinToString(",") { it.name }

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

/** A heading above a group of rows on a category screen. */
@Composable
fun SettingsGroupHeading(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.fillMaxWidth().padding(start = 28.dp, end = 16.dp, top = 20.dp, bottom = 8.dp),
    )
}

/** A short paragraph above a group, explaining it. */
@Composable
fun SettingsIntro(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(start = 28.dp, end = 24.dp, top = 8.dp, bottom = 12.dp),
    )
}

/** A rounded card holding a group of settings rows, in the same style as the call cards. */
@Composable
fun SettingsCard(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(
        shape = ListCardShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier.fillMaxWidth().padding(horizontal = 12.dp),
    ) {
        Column { content() }
    }
}

data class RequirementCopy(
    val icon: ImageVector,
    val title: Int,
    val body: Int,
    val action: Int,
)

fun copyFor(requirement: Requirement): RequirementCopy = when (requirement) {
    Requirement.NOTIFICATIONS -> RequirementCopy(
        Icons.Outlined.Notifications,
        R.string.setup_notifications_title,
        R.string.setup_notifications_body,
        R.string.setup_allow,
    )
    Requirement.MICROPHONE -> RequirementCopy(
        Icons.Outlined.Mic,
        R.string.setup_microphone_title,
        R.string.setup_microphone_body,
        R.string.setup_allow,
    )
    Requirement.FULL_SCREEN -> RequirementCopy(
        Icons.Outlined.Fullscreen,
        R.string.setup_full_screen_title,
        R.string.setup_full_screen_body,
        R.string.setup_open_settings,
    )
    Requirement.BLUETOOTH -> RequirementCopy(
        Icons.Outlined.Bluetooth,
        R.string.setup_bluetooth_title,
        R.string.setup_bluetooth_body,
        R.string.setup_allow,
    )
    Requirement.BATTERY -> RequirementCopy(
        Icons.Outlined.BatteryAlert,
        R.string.setup_battery_title,
        R.string.setup_battery_body,
        R.string.setup_battery_action,
    )
}

/** The search key of each requirement row. */
fun keyFor(requirement: Requirement): SettingKey = when (requirement) {
    Requirement.NOTIFICATIONS -> SettingKey.NOTIFICATIONS
    Requirement.MICROPHONE -> SettingKey.MICROPHONE
    Requirement.FULL_SCREEN -> SettingKey.FULL_SCREEN
    Requirement.BLUETOOTH -> SettingKey.BLUETOOTH
    Requirement.BATTERY -> SettingKey.BATTERY
}

@Composable
fun RequirementRow(
    icon: ImageVector,
    title: String,
    body: String,
    satisfied: Boolean,
    optional: Boolean,
    action: String?,
    onAction: () -> Unit,
) {
    val colors = LocalCallColors.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 2.dp).size(24.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (satisfied) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.heightIn(min = 32.dp),
                ) {
                    Icon(
                        Icons.Outlined.CheckCircle,
                        contentDescription = null,
                        tint = colors.connected,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        stringResource(R.string.setup_done),
                        style = MaterialTheme.typography.labelLarge,
                        color = colors.connected,
                    )
                }
            } else if (action != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    FilledTonalButton(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(action)
                    }
                    if (optional) {
                        Text(
                            stringResource(R.string.setup_optional),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

/** A setting that is on or off; the whole row toggles it, as in Android's own Settings. */
@Composable
fun SwitchRow(
    icon: ImageVector,
    title: String,
    body: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(24.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // The row handles the tap, so the switch itself only shows the state.
        Switch(checked = checked, onCheckedChange = null)
    }
}

/** A label and its value, with the same icon column as the other rows. */
@Composable
fun InfoRow(icon: ImageVector, label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(24.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        }
    }
}
