package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.meetings.CancelMeetingDialog
import dev.n8builds.commshub.ui.meetings.ChangeFailure
import dev.n8builds.commshub.ui.meetings.ChangeKind
import dev.n8builds.commshub.ui.meetings.ChangeNotice
import dev.n8builds.commshub.ui.meetings.ChangeNoticeDialog
import dev.n8builds.commshub.ui.meetings.MeetingsScreen
import dev.n8builds.commshub.ui.meetings.MeetingsState
import dev.n8builds.commshub.ui.meetings.MoveSummaryDialog
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * Cancel and reschedule on the Meetings tab, drawn with made-up data to `app/build/screenshots/meeting-change-*.png`.
 * Dialogs are captured on their own, as the owner sees them over the list. Names are made up; numbers are 555-01xx.
 * The clock is fixed so the words ("Saturday, Dec 12") do not drift.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class MeetingChangeScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val zone: ZoneId = ZoneId.of("America/Los_Angeles")
    private val locale: Locale = Locale.US
    private val now: Instant = Instant.parse("2026-12-11T18:00:00Z")

    private fun at(days: Long, hours: Long, minutes: Long = 0): String =
        now.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant().plus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).plus(minutes, ChronoUnit.MINUTES).toString()

    private fun meeting(id: String, name: String, start: String, minutes: Long, reason: String?, kind: MeetingKind = MeetingKind.CALL, number: String? = "+15555550101") = Meeting(
        id = id, status = MeetingStatus.CONFIRMED, kind = kind, startsAt = start,
        endsAt = Instant.parse(start).plus(minutes, ChronoUnit.MINUTES).toString(),
        guestName = name, reason = reason, callId = "call-$id", callerNumber = number,
    )

    private val alex = meeting("m1", "Alex Example", at(1, 15, 30), 30, "Quote for next week's kitchen job")
    private val blake = meeting("m2", "Blake Sample", at(2, 9), 60, "Walk through the site before the estimate", kind = MeetingKind.IN_PERSON, number = "+15555550103")
    private val items = listOf(alex, blake, meeting("m3", "Dana Demo", at(5, 11), 45, null, number = null))

    private fun shot(name: String, fontScale: Float = 1f, dark: Boolean = true, dialog: Boolean = false, content: @Composable () -> Unit) {
        // A dialog is its own window and does not take the density of the content around it: set the system scale.
        if (dialog) org.robolectric.RuntimeEnvironment.setFontScale(fontScale)
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) {
                    CompositionLocalProvider(LocalStartCall provides {}) { content() }
                }
            }
        }
        rule.waitForIdle()
        val node = if (dialog) rule.onNode(isDialog()) else rule.onRoot()
        node.captureRoboImage("build/screenshots/meeting-change-$name.png")
    }

    private fun chrome() = TabChrome.standard(
        selected = MainTab.MEETINGS, onSelect = {}, setupItemsMissing = 0, onOpenSetup = {}, activeCall = null,
        onReturnToCall = {}, snackbarHostState = SnackbarHostState(),
    )

    @Composable
    private fun List(state: MeetingsState = MeetingsState(items = items, loadedOnce = true)) {
        MeetingsScreen(
            state = state, listState = rememberLazyListState(), chrome = chrome(), onRefresh = {}, onOpenCall = {},
            onConfirm = {}, onDecline = {}, now = now,
        )
    }

    @Config(qualifiers = "w360dp-h780dp-xxhdpi")
    @Test fun `confirmed meetings with their two actions`() = shot("list-dark") { List() }

    @Config(qualifiers = "w360dp-h1100dp-xxhdpi")
    @Test fun `confirmed meetings at font scale 1_3`() = shot("list-dark-font1.3", fontScale = 1.3f) { List() }

    @Config(qualifiers = "w360dp-h780dp-xxhdpi")
    @Test fun `confirmed meetings, light`() = shot("list-light", dark = false) { List() }

    @Config(qualifiers = "w360dp-h780dp-xxhdpi")
    @Test fun `a change that was refused`() = shot("list-dark-refused") {
        List(
            MeetingsState(
                items = items, loadedOnce = true, changing = setOf("m2"),
                changeFailure = ChangeFailure("m1", ChangeKind.RESCHEDULE, HubError.Refused("time_taken", "Another meeting or hold is already at that time. Pick another time. Nothing was changed.")),
            ),
        )
    }

    @Test fun `the reschedule summary`() = shot("summary-dark", dialog = true) {
        MoveSummaryDialog(alex, Instant.parse(at(3, 10)), now, zone, locale, onBack = {}, onMove = {})
    }

    @Test fun `the reschedule summary at font scale 1_3`() = shot("summary-dark-font1.3", fontScale = 1.3f, dialog = true) {
        MoveSummaryDialog(alex, Instant.parse(at(3, 10)), now, zone, locale, onBack = {}, onMove = {})
    }

    @Test fun `the reschedule summary, light`() = shot("summary-light", dark = false, dialog = true) {
        MoveSummaryDialog(alex, Instant.parse(at(3, 10)), now, zone, locale, onBack = {}, onMove = {})
    }

    @Test fun `the reschedule summary for the time it already has`() = shot("summary-dark-same", dialog = true) {
        MoveSummaryDialog(alex, Instant.parse(alex.startsAt!!), now, zone, locale, onBack = {}, onMove = {})
    }

    @Test fun `the cancel question`() = shot("cancel-dark", dialog = true) {
        CancelMeetingDialog(alex, onCancel = {}, onKeep = {})
    }

    @Test fun `the notice after a cancel`() = shot("notice-cancelled-dark", dialog = true) {
        ChangeNoticeDialog(ChangeNotice(ChangeKind.CANCEL, alex, "The caller is not told automatically. Call them back to let them know."), now, zone, locale, onDone = {})
    }

    @Test fun `the notice after a move`() = shot("notice-moved-dark", dialog = true) {
        ChangeNoticeDialog(
            ChangeNotice(ChangeKind.RESCHEDULE, alex.copy(startsAt = at(3, 10), endsAt = at(3, 10, 30)), "The caller is not told automatically. Call them back to let them know."),
            now, zone, locale, onDone = {},
        )
    }

    @Test fun `the notice at font scale 1_3`() = shot("notice-moved-dark-font1.3", fontScale = 1.3f, dialog = true) {
        ChangeNoticeDialog(
            ChangeNotice(ChangeKind.RESCHEDULE, alex.copy(startsAt = at(3, 10), endsAt = at(3, 10, 30)), "The caller is not told automatically. Call them back to let them know."),
            now, zone, locale, onDone = {},
        )
    }

    @Test fun `the notice when the number is withheld`() = shot("notice-no-number-dark", dialog = true) {
        ChangeNoticeDialog(ChangeNotice(ChangeKind.CANCEL, items[2], null), now, zone, locale, onDone = {})
    }
}
