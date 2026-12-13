package dev.n8builds.commshub.ui.settings

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DataUsage
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.RingVolume
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.ui.hours.HoursFailureOf
import dev.n8builds.commshub.ui.hours.scheduleLine
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** The categories, in two groups: what calls do, then what is kept, who you are and which build this is. */
private val Groups = listOf(
    listOf(SettingsCategory.HOURS, SettingsCategory.RINGING, SettingsCategory.PHONE_SETUP, SettingsCategory.BLOCKED),
    listOf(SettingsCategory.DATA_STORAGE, SettingsCategory.ACCOUNT, SettingsCategory.ABOUT),
)

/**
 * The top of Settings: a search field, then one row per category with a live line of its state, in two cards. Typing
 * replaces the categories with the matching settings; tapping one opens its category at that row.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsListScreen(
    state: SettingsState,
    query: String,
    onQueryChange: (String) -> Unit,
    onOpen: (SettingsCategory, SettingKey?) -> Unit,
    onBack: () -> Unit,
    scroll: ScrollState,
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.setup_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scroll)
                .navigationBarsPadding()
                .padding(bottom = 24.dp),
        ) {
            SettingsSearchField(query, onQueryChange)
            if (query.isBlank()) {
                Groups.forEachIndexed { g, group ->
                    if (g > 0) Spacer(Modifier.height(12.dp))
                    SettingsCard {
                        group.filter { state.shows(it) }.forEachIndexed { index, category ->
                            if (index > 0) SettingsDivider()
                            CategoryRow(category, summaryFor(category, state), onClick = { onOpen(category, null) })
                        }
                    }
                }
            } else {
                SearchResults(state, query, onOpen)
            }
        }
    }
}

@Composable
private fun SettingsSearchField(query: String, onQueryChange: (String) -> Unit) {
    val focus = LocalFocusManager.current
    TextField(
        value = query,
        onValueChange = onQueryChange,
        singleLine = true,
        placeholder = { Text(stringResource(R.string.settings_search_hint), style = MaterialTheme.typography.bodyLarge) },
        leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
        trailingIcon = {
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.settings_search_clear))
                }
            }
        },
        shape = CircleShape,
        colors = TextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent,
            disabledIndicatorColor = Color.Transparent,
        ),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 12.dp).heightIn(min = 52.dp),
    )
}

/** What a category's line says, and whether it asks for attention. */
private data class Summary(val text: String, val tone: Tone = Tone.PLAIN)

private enum class Tone { PLAIN, GOOD, WARNING, NEWS }

@Composable
private fun summaryFor(category: SettingsCategory, state: SettingsState): Summary = when (category) {
    SettingsCategory.HOURS -> Summary(hoursSummary(state))
    SettingsCategory.RINGING -> {
        val tone = state.ringtone ?: stringResource(R.string.ringtone_loading)
        Summary(if (state.stayConnected) tone else stringResource(R.string.settings_ringing_push_only, tone))
    }
    SettingsCategory.PHONE_SETUP -> if (state.attention == 0) {
        Summary(stringResource(R.string.settings_setup_ready), Tone.GOOD)
    } else {
        Summary(pluralStringResource(R.plurals.settings_setup_attention, state.attention, state.attention), Tone.WARNING)
    }
    SettingsCategory.BLOCKED -> Summary(
        when (val count = state.blockedCount) {
            null -> stringResource(R.string.settings_blocked_summary)
            0 -> stringResource(R.string.settings_blocked_none)
            else -> pluralStringResource(R.plurals.settings_blocked_count, count, count)
        },
    )
    SettingsCategory.DATA_STORAGE -> dataStorageSummary(state.dataStorage)
    SettingsCategory.ACCOUNT -> Summary(state.account?.email?.takeIf { it.isNotBlank() } ?: stringResource(R.string.settings_account_signed_in))
    SettingsCategory.ABOUT -> state.pendingUpdate?.let { Summary(stringResource(R.string.settings_about_update, it), Tone.NEWS) }
        ?: Summary(stringResource(R.string.settings_about_summary, state.versionName))
}

/** "0.5 MB of 20 MB, 12 recordings"; amber when the database nears what the nightly backup can copy. */
@Composable
private fun dataStorageSummary(data: DataStorageState?): Summary {
    val storage = data?.storage ?: return Summary(stringResource(R.string.data_storage_summary_loading))
    val bytes = storage.databaseBytes ?: return Summary(stringResource(R.string.data_storage_summary_loading))
    return Summary(
        stringResource(
            R.string.data_storage_summary,
            DataStorageText.size(bytes),
            DataStorageText.size(storage.backupLimitBytes),
            counted(R.plurals.data_storage_recordings, storage.recordings),
        ),
        if (storage.attention) Tone.WARNING else Tone.PLAIN,
    )
}

@Composable
private fun hoursSummary(state: SettingsState): String {
    val server = state.hours.server
        ?: return stringResource(
            if (state.hours.failure?.of == HoursFailureOf.LOAD) R.string.settings_hours_failed else R.string.settings_hours_loading,
        )
    if (server.takeAll) return stringResource(R.string.settings_hours_take_all)
    val now = stringResource(if (server.ringsNow) R.string.settings_hours_ringing_now else R.string.settings_hours_receptionist_now)
    val active = SettingsSummary.activeSchedules(server.schedules)
    return when (active.size) {
        0 -> stringResource(R.string.settings_hours_none_on, now)
        1 -> stringResource(R.string.settings_hours_one_on, now, scheduleLine(active.single()))
        else -> pluralStringResource(R.plurals.settings_hours_many_on, active.size, active.size, now)
    }
}

/** The icon of each category; the About icon turns into the update icon when an update waits. */
fun categoryIcon(category: SettingsCategory, update: Boolean = false): ImageVector = when (category) {
    SettingsCategory.HOURS -> Icons.Outlined.Schedule
    SettingsCategory.RINGING -> Icons.Outlined.RingVolume
    SettingsCategory.PHONE_SETUP -> Icons.Outlined.PhoneAndroid
    SettingsCategory.BLOCKED -> Icons.Outlined.Block
    SettingsCategory.DATA_STORAGE -> Icons.Outlined.DataUsage
    SettingsCategory.ACCOUNT -> Icons.Outlined.AccountCircle
    SettingsCategory.ABOUT -> if (update) Icons.Outlined.SystemUpdate else Icons.Outlined.Info
}

@Composable
private fun toneColor(tone: Tone): Color {
    val colors = LocalCallColors.current
    return when (tone) {
        Tone.PLAIN -> MaterialTheme.colorScheme.onSurfaceVariant
        Tone.GOOD -> colors.connected
        Tone.WARNING -> colors.connecting
        Tone.NEWS -> MaterialTheme.colorScheme.primary
    }
}

/**
 * A plain 24 dp icon in the line's color: the round badges were dropped to save room; color is kept only where it
 * means something (amber: needs attention, green: ready, blue: an update waits).
 */
@Composable
private fun CategoryRow(category: SettingsCategory, summary: Summary, onClick: () -> Unit) {
    val color = toneColor(summary.tone)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 60.dp)
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(categoryIcon(category, update = summary.tone == Tone.NEWS), contentDescription = null, tint = color, modifier = Modifier.size(24.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(stringResource(category.title), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            Text(summary.text, style = MaterialTheme.typography.bodyMedium, color = color, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun SearchResults(state: SettingsState, query: String, onOpen: (SettingsCategory, SettingKey?) -> Unit) {
    val context = LocalContext.current
    val matches = remember(query, state) { SettingsIndex.search(query, context::getString) { state.shows(it) } }
    if (matches.isEmpty()) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.Outlined.SearchOff, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(40.dp))
            Text(
                stringResource(R.string.settings_search_none, query.trim()),
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurface,
                textAlign = TextAlign.Center,
            )
            Text(
                stringResource(R.string.settings_search_none_body),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
        return
    }
    SettingsCard {
        matches.forEachIndexed { index, item ->
            if (index > 0) SettingsDivider()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) { onOpen(item.category, item.key) }
                    .heightIn(min = 56.dp)
                    .padding(horizontal = 20.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Icon(categoryIcon(item.category), contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(24.dp))
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(stringResource(item.title), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                    Text(
                        stringResource(item.category.title),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
