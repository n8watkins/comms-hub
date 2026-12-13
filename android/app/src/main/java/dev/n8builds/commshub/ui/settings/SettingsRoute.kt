package dev.n8builds.commshub.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.blocked.BlockedNumbersRoute
import dev.n8builds.commshub.ui.blocked.BlockedPhase
import dev.n8builds.commshub.ui.blocked.rememberBlockedNumbersController
import dev.n8builds.commshub.ui.call.HideConnectionSettingRow
import dev.n8builds.commshub.ui.call.RingtoneSettingRow
import dev.n8builds.commshub.ui.call.TestRingSettingRow
import dev.n8builds.commshub.ui.hours.HoursController
import dev.n8builds.commshub.ui.hours.HoursSettingsRows
import dev.n8builds.commshub.ui.hours.ScheduleEditorRoute
import dev.n8builds.commshub.update.UpdateRow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Settings in the running app: the list, or the category in [page]. Back (the arrow or the system gesture) on a
 * category returns to the list; on the list it first clears a search, then leaves Settings through [onClose].
 * The search text, the list's scroll position and the row search opened stay across rotation.
 */
@Composable
fun SettingsRoute(
    graph: AppGraph,
    requirements: List<RequirementState>,
    hoursController: HoursController,
    page: SettingsCategory?,
    onPageChange: (SettingsCategory?) -> Unit,
    actions: SettingsActions,
    onClose: () -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var highlight by rememberSaveable { mutableStateOf<SettingKey?>(null) }
    val listScroll = rememberScrollState()

    val stayConnected by graph.stayConnected.collectAsStateWithLifecycle()
    val hours by hoursController.state.collectAsState()
    val blocked = rememberBlockedNumbersController(graph)
    val blockedState by blocked.state.collectAsStateWithLifecycle()
    var ringtone by remember { mutableStateOf<String?>(null) }

    // Each time Settings opens, the list lines ask for what they show; the category screens refresh on their own too.
    LaunchedEffect(Unit) {
        // A schedule left open in the editor when Settings closed is not kept: Settings always opens on its list or page.
        hoursController.close()
        hoursController.refresh()
        blocked.load()
    }
    // Read again on the way back to the list, so a ringtone picked on the Ringing screen shows at once.
    LaunchedEffect(page) {
        if (page == null) ringtone = withContext(Dispatchers.IO) { graph.ringtones.title() }
    }

    val state = SettingsState(
        requirements = requirements,
        pushConfigured = BuildConfig.PUSH_CONFIGURED,
        stayConnected = stayConnected,
        account = graph.sessionStore.load(),
        versionName = BuildConfig.VERSION_NAME,
        versionCode = BuildConfig.VERSION_CODE,
        pendingUpdate = pendingUpdateVersion(graph.updates),
        ringtone = ringtone,
        hours = hours,
        blockedCount = blockedState.items.size.takeIf { blockedState.phase == BlockedPhase.LOADED },
    )
    val slots = SettingsSlots(
        hours = { HoursSettingsRows(hoursController) },
        scheduleEditor = { ScheduleEditorRoute(hoursController) },
        ringtone = { RingtoneSettingRow() },
        testRing = { TestRingSettingRow() },
        hideConnection = { HideConnectionSettingRow() },
        updateCard = { UpdateRow(graph.updates) },
        blocked = { onBack -> BlockedNumbersRoute(controller = blocked, onBack = onBack) },
    )

    fun backToList() {
        highlight = null
        onPageChange(null)
    }

    if (page == null) {
        BackHandler(enabled = query.isNotEmpty()) { query = "" }
        SettingsListScreen(
            state = state,
            query = query,
            onQueryChange = { query = it },
            onOpen = { category, key ->
                highlight = key
                onPageChange(category)
            },
            onBack = onClose,
            scroll = listScroll,
        )
    } else {
        BackHandler { backToList() }
        key(page) {
            SettingsCategoryScreen(
                category = page,
                state = state,
                slots = slots,
                actions = actions,
                highlight = highlight,
                onBack = ::backToList,
                scroll = rememberScrollState(),
            )
        }
    }
}
