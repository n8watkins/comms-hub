package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.ui.hours.HoursBusy
import dev.n8builds.commshub.ui.hours.HoursFailure
import dev.n8builds.commshub.ui.hours.HoursFailureOf
import dev.n8builds.commshub.ui.hours.HoursSection
import dev.n8builds.commshub.ui.hours.HoursState
import dev.n8builds.commshub.ui.hours.ScheduleEditing
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The Hours part of Settings, drawn with made-up hours to `app/build/screenshots/hours-*.png`. The phone is
 * taller than the other screenshots (360 x 1500 dp) so the whole week fits in one picture.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h1500dp-xxhdpi")
class HoursScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val nine = RingWindow(9 * 60, 17 * 60)
    private val weekdays = List(7) { if (it < 5) listOf(nine) else emptyList() }
    private val split = weekdays.mapIndexed { i, d -> if (i == 2) listOf(RingWindow(8 * 60, 12 * 60), RingWindow(13 * 60, 18 * 60)) else d }

    private fun hours(takeAll: Boolean = false, days: List<List<RingWindow>> = weekdays, ringsNow: Boolean = true, message: String = "Ringing you now.", saved: Boolean = true) =
        RingHours(takeAll, days, saved, ringsNow, message)

    private fun shot(name: String, state: HoursState, fontScale: Float = 1f, dark: Boolean = true) {
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) { Page(state) }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/hours-$name.png")
    }

    @Composable
    private fun Page(state: HoursState) {
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                Text(
                    "Hours",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
                )
                Surface(
                    shape = ListCardShape,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                ) {
                    HoursSection(state, onTakeAll = {}, onEdit = {}, onSave = {}, onDiscard = {}, onRetry = {})
                }
            }
        }
    }

    @Test
    fun `switch off with a schedule`() = shot("switch-off", HoursState(server = hours()))

    @Test
    fun `switch off with a schedule, light`() = shot("switch-off-light", HoursState(server = hours()), dark = false)

    @Test
    fun `switch off outside the hours with a split day`() = shot(
        "outside-hours",
        HoursState(server = hours(days = split, ringsNow = false, message = "The receptionist is taking calls: outside your hours.")),
    )

    @Test
    fun `switch on`() = shot(
        "switch-on",
        HoursState(server = hours(takeAll = true, ringsNow = false, message = "The receptionist is taking calls: you turned this on.")),
    )

    @Test
    fun `empty schedule`() = shot(
        "empty",
        HoursState(server = hours(days = ScheduleEditing.empty(), ringsNow = false, message = "The receptionist is taking calls: outside your hours.")),
    )

    @Test
    fun `nothing saved yet`() = shot("not-saved", HoursState(server = hours(saved = false, days = List(7) { listOf(RingWindow(8 * 60, 21 * 60)) })))

    @Test
    fun `unsaved changes`() = shot("unsaved", HoursState(server = hours(), draft = split))

    @Test
    fun `save refused`() = shot(
        "save-failed",
        HoursState(
            server = hours(),
            draft = split,
            failure = HoursFailure(HoursFailureOf.SAVE, HubError.Refused("bad_settings", "Wednesday has ring windows that overlap. Nothing was changed.")),
        ),
    )

    @Test
    fun `load failed`() = shot("load-failed", HoursState(failure = HoursFailure(HoursFailureOf.LOAD, HubError.NoNetwork)))

    @Test
    fun `loading`() = shot("loading", HoursState(busy = HoursBusy.LOADING))

    @Test
    fun `large font`() = shot("font-1-3", HoursState(server = hours(days = split), draft = split.mapIndexed { i, d -> if (i == 6) listOf(RingWindow(10 * 60, 14 * 60)) else d }), fontScale = 1.3f)

    @Test
    fun `large font with the switch on`() = shot(
        "font-1-3-switch-on",
        HoursState(server = hours(takeAll = true, ringsNow = false, message = "The receptionist is taking calls: you turned this on.")),
        fontScale = 1.3f,
    )
}
