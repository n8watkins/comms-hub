package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.hours.HoursBusy
import dev.n8builds.commshub.ui.hours.HoursFailure
import dev.n8builds.commshub.ui.hours.HoursFailureOf
import dev.n8builds.commshub.ui.hours.HoursState
import dev.n8builds.commshub.ui.hours.ScheduleEditing
import dev.n8builds.commshub.ui.hours.ScheduleEditor
import dev.n8builds.commshub.ui.settings.SettingsCategory
import dev.n8builds.commshub.ui.settings.SettingsCategoryScreen
import dev.n8builds.commshub.ui.settings.SettingsFixtures
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The Hours screen of Settings and its schedule editor, drawn with made-up schedules to
 * `app/build/screenshots/hours-*.png` on a 360 x 780 dp phone, so what falls below the fold shows honestly.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class HoursScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val three = SettingsFixtures.schedules
    private val suggestion = RingSchedule("default", "Ring me", ScheduleEditing.EVERY_DAY, 8 * 60, 21 * 60, enabled = true)
    private val outside = "The receptionist is taking calls: outside your hours."

    private fun hours(
        takeAll: Boolean = false,
        schedules: List<RingSchedule> = three,
        ringsNow: Boolean = true,
        message: String = "Ringing you now.",
        saved: Boolean = true,
    ) = RingHours(takeAll, schedules, saved, ringsNow, message)

    private fun shot(name: String, state: HoursState, fontScale: Float = 1f, dark: Boolean = true) {
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) {
                    SettingsCategoryScreen(
                        category = SettingsCategory.HOURS,
                        state = SettingsFixtures.allGood.copy(hours = state),
                        slots = SettingsFixtures.slots(state),
                        actions = SettingsFixtures.actions,
                        highlight = null,
                        onBack = {},
                        scroll = rememberScrollState(),
                    )
                }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/hours-$name.png")
    }

    @Test fun threeSchedules() = shot("three-dark", HoursState(server = hours()))

    @Test fun threeSchedulesLight() = shot("three-light", HoursState(server = hours()), dark = false)

    @Test fun threeSchedulesLargeFont() = shot("three-dark-font1.3", HoursState(server = hours()), fontScale = 1.3f)

    @Test fun noneSaved() = shot("not-saved-dark", HoursState(server = hours(schedules = listOf(suggestion), saved = false)))

    @Test fun empty() = shot("empty-dark", HoursState(server = hours(schedules = emptyList(), ringsNow = false, message = outside)))

    @Test fun outsideHours() = shot("outside-dark", HoursState(server = hours(ringsNow = false, message = outside)))

    @Test fun takeAllOn() = shot(
        "take-all-dark",
        HoursState(server = hours(takeAll = true, ringsNow = false, message = "The receptionist is taking calls: you turned this on.")),
    )

    @Test fun switching() = shot("switching-dark", HoursState(server = hours(), busy = HoursBusy.SWITCHING, switching = "s3"))

    @Test fun switchFailed() = shot(
        "switch-failed-dark",
        HoursState(server = hours(), failure = HoursFailure(HoursFailureOf.SWITCH, HubError.NoNetwork)),
    )

    @Test fun loadFailed() = shot("load-failed-dark", HoursState(failure = HoursFailure(HoursFailureOf.LOAD, HubError.NoNetwork)))

    @Test fun loading() = shot("loading-dark", HoursState(busy = HoursBusy.LOADING))

    @Test fun editor() = shot("editor-dark", HoursState(server = hours(), editor = ScheduleEditor(three[2], isNew = false)))

    @Test fun editorLight() = shot("editor-light", HoursState(server = hours(), editor = ScheduleEditor(three[2], isNew = false)), dark = false)

    @Test fun editorNew() = shot(
        "editor-new-dark",
        HoursState(server = hours(), editor = ScheduleEditor(three[0].copy(id = "s9", name = "Schedule 4"), isNew = true)),
    )

    @Test fun editorProblems() = shot(
        "editor-problems-dark",
        HoursState(
            server = hours(),
            editor = ScheduleEditor(three[1].copy(days = emptyList()), isNew = false),
            failure = HoursFailure(HoursFailureOf.SAVE, HubError.Unreachable),
        ),
    )

    @Test fun editorLargeFont() = shot("editor-dark-font1.3", HoursState(server = hours(), editor = ScheduleEditor(three[2], isNew = false)), fontScale = 1.3f)
}
