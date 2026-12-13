package dev.n8builds.commshub.ui.settings

import androidx.compose.runtime.Composable
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.hours.HoursState

/** Everything the Settings screens show, as plain values, so the screenshot tests can draw them with made-up data. */
data class SettingsState(
    val requirements: List<RequirementState>,
    val pushConfigured: Boolean,
    val stayConnected: Boolean,
    val account: AppSession?,
    val versionName: String,
    val versionCode: Int,
    /** The version of a downloaded or offered update ("0.2.0"), or null when there is none (always null in store builds). */
    val pendingUpdate: String? = null,
    /** The ringtone's name, or null while it is read. */
    val ringtone: String? = null,
    val hours: HoursState = HoursState(),
    /** How many numbers are blocked, or null before the server answered. */
    val blockedCount: Int? = null,
    /** Data and storage, or null on a server without it (then the category and its rows are not shown at all). */
    val dataStorage: DataStorageState? = null,
) {
    /** Things Android must still allow; the Phone setup line turns to the warning color when it is above 0. */
    val attention: Int get() = SettingsSummary.needsAttention(requirements, pushConfigured)

    /** Whether this phone shows the row of [key] at all, so search does not offer a row that is not there. */
    fun shows(key: SettingKey): Boolean = when (key) {
        SettingKey.PUSH -> !pushConfigured
        SettingKey.NOTIFICATIONS, SettingKey.MICROPHONE, SettingKey.FULL_SCREEN, SettingKey.BLUETOOTH, SettingKey.BATTERY ->
            requirements.any { keyFor(it.requirement) == key }
        SettingKey.GOOGLE_ACCOUNT -> !account?.email.isNullOrBlank()
        SettingKey.CALLER_ID -> account != null
        SettingKey.STORAGE_USE, SettingKey.RETENTION_RECORDINGS, SettingKey.RETENTION_TRANSCRIPTS -> dataStorage != null
        SettingKey.RETENTION_SUGGESTION -> dataStorage?.retention?.chosen == false
        else -> true
    }

    /** Whether the Settings list shows [category]. */
    fun shows(category: SettingsCategory): Boolean = category != SettingsCategory.DATA_STORAGE || dataStorage != null
}

/** What the Settings rows do. Every one of them is the same call the old single Settings page made. */
class SettingsActions(
    val onFix: (RequirementState) -> Unit,
    val onStayConnectedChange: (Boolean) -> Unit,
    val onSignOut: () -> Unit,
)

/**
 * The parts of Settings that need the running app (the graph, Android's pickers and settings screens). The app passes
 * the live rows; the screenshot tests pass the preview rows.
 */
class SettingsSlots(
    /** The Hours screen's content: the switch, the schedules and their notes, as several cards. */
    val hours: @Composable () -> Unit,
    /** The whole schedule editor, with its own top bar, drawn while [HoursState.editor] is set. */
    val scheduleEditor: @Composable () -> Unit,
    val ringtone: @Composable () -> Unit,
    val testRing: @Composable () -> Unit,
    val hideConnection: @Composable () -> Unit,
    /** The update card of the direct build; draws nothing when there is nothing to do. */
    val updateCard: @Composable () -> Unit,
    /** The whole Blocked numbers screen, with its own top bar. */
    val blocked: @Composable (onBack: () -> Unit) -> Unit,
    /** The Data and storage screen's content ([DataStoragePage]), with the row search opened it at. */
    val dataStorage: @Composable (highlight: SettingKey?) -> Unit = {},
)
