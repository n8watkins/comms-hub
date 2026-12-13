package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.BlockedNumber
import dev.n8builds.commshub.data.RetentionPeriod
import dev.n8builds.commshub.data.RetentionSettings
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.StorageUse
import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.system.Fix
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.blocked.BlockedNumbersScreen
import dev.n8builds.commshub.ui.blocked.BlockedNumbersState
import dev.n8builds.commshub.ui.blocked.BlockedPhase
import dev.n8builds.commshub.ui.call.PreviewHideConnectionSettingRow
import dev.n8builds.commshub.ui.call.PreviewRingtoneSettingRow
import dev.n8builds.commshub.ui.call.PreviewTestRingSettingRow
import dev.n8builds.commshub.ui.hours.HoursSection
import dev.n8builds.commshub.ui.hours.HoursState
import dev.n8builds.commshub.ui.hours.ScheduleEditorScreen
import java.time.Instant
import java.time.ZoneId

/** Made-up Settings data for the screenshot and coverage tests. Numbers are in the 555-01xx range. */
object SettingsFixtures {

    /** Three schedules: weekdays 9 to 5, weekend late mornings, and a Friday night shift past midnight that is off. */
    val schedules = listOf(
        RingSchedule("s1", "Office hours", listOf(0, 1, 2, 3, 4), 9 * 60, 17 * 60, enabled = true),
        RingSchedule("s2", "Weekend", listOf(5, 6), 10 * 60, 14 * 60, enabled = true),
        RingSchedule("s3", "Late shift", listOf(4), 22 * 60, 2 * 60, enabled = false),
    )

    val hours = HoursState(server = RingHours(takeAll = false, schedules = schedules, saved = true, ringsNow = true, message = "Ringing you now."))

    private fun requirement(r: Requirement, satisfied: Boolean, optional: Boolean = false) =
        RequirementState(r, satisfied, optional, Fix.Permission("p"))

    val allAllowed = listOf(
        requirement(Requirement.NOTIFICATIONS, true),
        requirement(Requirement.MICROPHONE, true),
        requirement(Requirement.FULL_SCREEN, true),
        requirement(Requirement.BLUETOOTH, true, optional = true),
        requirement(Requirement.BATTERY, true),
    )

    /** Full-screen calls and Battery still to allow; Bluetooth (optional) too. */
    val twoMissing = listOf(
        requirement(Requirement.NOTIFICATIONS, true),
        requirement(Requirement.MICROPHONE, true),
        requirement(Requirement.FULL_SCREEN, false),
        requirement(Requirement.BLUETOOTH, false, optional = true),
        requirement(Requirement.BATTERY, false),
    )

    val noneAllowed = Requirement.entries.map { requirement(it, false, optional = it == Requirement.BLUETOOTH) }

    private const val MB = 1024L * 1024L

    /** 0.5 MB of 20 MB, 12 recordings with 48 MB of audio, the oldest call from Nov 30. */
    val storage = StorageUse(MB / 2, 20 * MB, false, 48, 12, 48 * MB, 30, "2026-11-30T18:00:00Z")

    /** Never chosen: everything kept, the suggestion shown. */
    val dataUnset = DataStorageState(
        retention = RetentionSettings(RetentionPeriod.FOREVER, RetentionPeriod.FOREVER, chosen = false),
        storage = storage,
        loading = false,
    )

    /** Chosen: recordings 90 days, transcripts and summaries 1 year. */
    val dataSet = dataUnset.copy(retention = RetentionSettings(RetentionPeriod.DAYS_90, RetentionPeriod.YEAR_1, chosen = true))

    /** The database past 70% of what the backup can copy. */
    val dataFull = dataSet.copy(storage = storage.copy(databaseBytes = 16 * MB, attention = true, calls = 4210, recordings = 380, recordingBytes = 1229 * MB))

    val allGood = SettingsState(
        requirements = allAllowed,
        pushConfigured = true,
        stayConnected = true,
        account = AppSession("t", "d", "alex@example.com", "+15555550100"),
        versionName = "0.1.9",
        versionCode = 10,
        ringtone = "Default (Example Tone)",
        hours = hours,
        blockedCount = 3,
        dataStorage = dataSet,
    )

    val attention = allGood.copy(requirements = twoMissing, pendingUpdate = "0.2.0", dataStorage = dataFull)

    /** Every row that can exist shows: push missing, every requirement still to allow, retention not chosen. */
    val everyRow = allGood.copy(requirements = noneAllowed, pushConfigured = false, dataStorage = dataUnset)

    val now: Instant = Instant.parse("2026-12-12T18:00:00Z")

    val blocked = BlockedNumbersState(
        phase = BlockedPhase.LOADED,
        items = listOf(
            BlockedNumber("+15555550101", "Car warranty calls", "2026-12-10T17:00:00Z", "2026-12-11T16:00:00Z", 4),
            BlockedNumber("+15555550102", null, "2026-11-28T17:00:00Z", "2026-11-28T17:00:00Z", 1),
            BlockedNumber("+15555550103", null, "2025-08-03T17:00:00Z", null, 0),
        ),
    )

    fun slots(hoursState: HoursState = hours, data: DataStorageState = dataUnset) = SettingsSlots(
        hours = { HoursSection(hoursState, onTakeAll = {}, onToggle = { _, _ -> }, onOpen = {}, onAdd = {}, onRetry = {}) },
        scheduleEditor = {
            hoursState.editor?.let { editor ->
                ScheduleEditorScreen(editor, hoursState, onChange = {}, onCancel = {}, onSave = {}, onDelete = {})
            }
        },
        ringtone = { PreviewRingtoneSettingRow("Default (Example Tone)") },
        testRing = { PreviewTestRingSettingRow() },
        hideConnection = { PreviewHideConnectionSettingRow() },
        updateCard = {},
        blocked = { onBack ->
            BlockedNumbersScreen(state = blocked, onBack = onBack, onRetry = {}, onUnblock = {}, now = now, zone = ZoneId.of("America/Los_Angeles"))
        },
        dataStorage = { highlight -> DataStoragePage(data, DataStorageActions.NONE, highlight, now = now, zone = ZoneId.of("America/Los_Angeles")) },
    )

    val actions = SettingsActions(onFix = {}, onStayConnectedChange = {}, onSignOut = {})
}
