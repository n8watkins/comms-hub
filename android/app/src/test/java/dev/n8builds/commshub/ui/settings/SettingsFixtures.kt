package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.BlockedNumber
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingWindow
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
import java.time.Instant
import java.time.ZoneId

/** Made-up Settings data for the screenshot and coverage tests. Numbers are in the 555-01xx range. */
object SettingsFixtures {

    private val nineToFive = RingWindow(9 * 60, 17 * 60)
    val weekdays: List<List<RingWindow>> = List(7) { if (it < 5) listOf(nineToFive) else emptyList() }

    val hours = HoursState(server = RingHours(takeAll = false, days = weekdays, saved = true, ringsNow = true, message = "Ringing you now."))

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
    )

    val attention = allGood.copy(requirements = twoMissing, pendingUpdate = "0.2.0")

    /** Every row that can exist shows: push missing, every requirement still to allow. */
    val everyRow = allGood.copy(requirements = noneAllowed, pushConfigured = false)

    val now: Instant = Instant.parse("2026-12-12T18:00:00Z")

    val blocked = BlockedNumbersState(
        phase = BlockedPhase.LOADED,
        items = listOf(
            BlockedNumber("+15555550101", "Car warranty calls", "2026-12-10T17:00:00Z", "2026-12-11T16:00:00Z", 4),
            BlockedNumber("+15555550102", null, "2026-11-28T17:00:00Z", "2026-11-28T17:00:00Z", 1),
            BlockedNumber("+15555550103", null, "2025-08-03T17:00:00Z", null, 0),
        ),
    )

    fun slots(hoursState: HoursState = hours) = SettingsSlots(
        hours = { HoursSection(hoursState, onTakeAll = {}, onEdit = {}, onSave = {}, onDiscard = {}, onRetry = {}) },
        ringtone = { PreviewRingtoneSettingRow("Default (Example Tone)") },
        testRing = { PreviewTestRingSettingRow() },
        hideConnection = { PreviewHideConnectionSettingRow() },
        updateCard = {},
        blocked = { onBack ->
            BlockedNumbersScreen(state = blocked, onBack = onBack, onRetry = {}, onUnblock = {}, now = now, zone = ZoneId.of("America/Los_Angeles"))
        },
    )

    val actions = SettingsActions(onFix = {}, onStayConnectedChange = {}, onSignOut = {})
}
