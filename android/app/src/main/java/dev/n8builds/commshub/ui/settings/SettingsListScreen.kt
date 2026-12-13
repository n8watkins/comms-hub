package dev.n8builds.commshub.ui.settings

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Close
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
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.ui.hours.HoursFailureOf
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** The categories, in two groups: what calls do, then who you are and which build this is. */
private val Groups = listOf(
    listOf(SettingsCategory.HOURS, SettingsCategory.RINGING, SettingsCategory.PHONE_SETUP, SettingsCategory.BLOCKED),
    listOf(SettingsCategory.ACCOUNT, SettingsCategory.ABOUT),
)

/**
 * The top of Settings: a search field, then one row per category with a live line of its state. Typing replaces the
 * categories with the matching settings; tapping one opens its category at that row.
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
                Groups.forEach { group ->
                    Column(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        group.forEachIndexed { index, category ->
                            CategoryRow(
                                category = category,
                                summary = summaryFor(category, state),
                                shape = segmentShape(index, group.size),
                                onClick = { onOpen(category, null) },
                            )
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
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).heightIn(min = 56.dp),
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
    SettingsCategory.ACCOUNT -> Summary(state.account?.email?.takeIf { it.isNotBlank() } ?: stringResource(R.string.settings_account_signed_in))
    SettingsCategory.ABOUT -> state.pendingUpdate?.let { Summary(stringResource(R.string.settings_about_update, it), Tone.NEWS) }
        ?: Summary(stringResource(R.string.settings_about_summary, state.versionName))
}

@Composable
private fun hoursSummary(state: SettingsState): String {
    val server = state.hours.server
        ?: return stringResource(
            if (state.hours.failure?.of == HoursFailureOf.LOAD) R.string.settings_hours_failed else R.string.settings_hours_loading,
        )
    if (server.takeAll) return stringResource(R.string.settings_hours_take_all)
    val now = stringResource(if (server.ringsNow) R.string.settings_hours_ringing_now else R.string.settings_hours_receptionist_now)
    return when (val week = SettingsSummary.week(server.days)) {
        WeekShape.None -> stringResource(R.string.settings_hours_week_none, now)
        is WeekShape.EveryDay -> stringResource(R.string.settings_hours_week_every_day, now, SettingsSummary.shortWindow(week.window))
        is WeekShape.Weekdays -> stringResource(R.string.settings_hours_week_weekdays, now, SettingsSummary.shortWindow(week.window))
        is WeekShape.SomeDays -> pluralStringResource(R.plurals.settings_hours_week_days, week.days, week.days, now)
    }
}

/** The icon of each category; the About icon turns into the update icon when an update waits. */
fun categoryIcon(category: SettingsCategory, update: Boolean = false): ImageVector = when (category) {
    SettingsCategory.HOURS -> Icons.Outlined.Schedule
    SettingsCategory.RINGING -> Icons.Outlined.RingVolume
    SettingsCategory.PHONE_SETUP -> Icons.Outlined.PhoneAndroid
    SettingsCategory.BLOCKED -> Icons.Outlined.Block
    SettingsCategory.ACCOUNT -> Icons.Outlined.AccountCircle
    SettingsCategory.ABOUT -> if (update) Icons.Outlined.SystemUpdate else Icons.Outlined.Info
}

/** The round disc behind a category's icon, one tone per category so the list can be read at a glance. */
@Composable
private fun CategoryDisc(category: SettingsCategory, tone: Tone = Tone.PLAIN, size: Int = 40) {
    val scheme = MaterialTheme.colorScheme
    val calls = LocalCallColors.current
    // Color is kept for meaning: blue and mauve mark the two everyday categories, green or amber says whether the
    // phone is ready, the update turns About blue; the rest stay neutral so they never read as a warning.
    val (container, content) = when (tone) {
        Tone.WARNING -> calls.connecting.copy(alpha = 0.22f) to calls.connecting
        Tone.GOOD -> calls.connected.copy(alpha = 0.18f) to calls.connected
        Tone.NEWS -> scheme.primary to scheme.onPrimary
        Tone.PLAIN -> when (category) {
            SettingsCategory.HOURS -> scheme.primaryContainer to scheme.onPrimaryContainer
            SettingsCategory.RINGING -> scheme.tertiaryContainer to scheme.onTertiaryContainer
            SettingsCategory.ACCOUNT -> scheme.secondaryContainer to scheme.onSecondaryContainer
            SettingsCategory.PHONE_SETUP, SettingsCategory.BLOCKED, SettingsCategory.ABOUT ->
                scheme.surfaceContainerHighest to scheme.onSurfaceVariant
        }
    }
    Box(
        modifier = Modifier.size(size.dp).background(container, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(categoryIcon(category, update = tone == Tone.NEWS), contentDescription = null, tint = content, modifier = Modifier.size((size * 0.55f).dp))
    }
}

/** Rounded outer corners on the first and last row of a group, small ones between, as in Android's own Settings. */
private fun segmentShape(index: Int, count: Int): RoundedCornerShape {
    val outer = 20.dp
    val inner = 4.dp
    return RoundedCornerShape(
        topStart = if (index == 0) outer else inner,
        topEnd = if (index == 0) outer else inner,
        bottomStart = if (index == count - 1) outer else inner,
        bottomEnd = if (index == count - 1) outer else inner,
    )
}

@Composable
private fun CategoryRow(category: SettingsCategory, summary: Summary, shape: RoundedCornerShape, onClick: () -> Unit) {
    val colors = LocalCallColors.current
    val summaryColor = when (summary.tone) {
        Tone.PLAIN -> MaterialTheme.colorScheme.onSurfaceVariant
        Tone.GOOD -> colors.connected
        Tone.WARNING -> colors.connecting
        Tone.NEWS -> MaterialTheme.colorScheme.primary
    }
    Surface(
        onClick = onClick,
        shape = shape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.heightIn(min = 72.dp).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            CategoryDisc(category, summary.tone)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stringResource(category.title), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(
                    summary.text,
                    style = MaterialTheme.typography.bodyMedium,
                    color = summaryColor,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun SearchResults(state: SettingsState, query: String, onOpen: (SettingsCategory, SettingKey?) -> Unit) {
    val context = LocalContext.current
    val matches = remember(query, state) { SettingsIndex.search(query, context::getString, state::shows) }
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
    Column(
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        matches.forEachIndexed { index, item ->
            Surface(
                onClick = { onOpen(item.category, item.key) },
                shape = segmentShape(index, matches.size),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.heightIn(min = 64.dp).padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    CategoryDisc(item.category, size = 36)
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(stringResource(item.title), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                        Text(
                            stringResource(item.category.title),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}
