package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.ui.settings.SettingKey
import dev.n8builds.commshub.ui.settings.SettingsCategory
import dev.n8builds.commshub.ui.settings.SettingsCategoryScreen
import dev.n8builds.commshub.ui.settings.SettingsFixtures
import dev.n8builds.commshub.ui.settings.SettingsListScreen
import dev.n8builds.commshub.ui.settings.SettingsState
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The tiered Settings drawn with made-up data to `app/build/screenshots/settings-*.png`: the list (all good, with
 * attention items, light, large font), search with and without matches, and each category screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class SettingsScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private fun shot(name: String, fontScale: Float = 1f, dark: Boolean = true, settle: Long? = null, content: @Composable () -> Unit) {
        if (settle != null) rule.mainClock.autoAdvance = false
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) { content() }
            }
        }
        if (settle != null) rule.mainClock.advanceTimeBy(settle) else rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/settings-$name.png")
    }

    @Composable
    private fun Top(state: SettingsState = SettingsFixtures.allGood, query: String = "") {
        SettingsListScreen(state = state, query = query, onQueryChange = {}, onOpen = { _, _ -> }, onBack = {}, scroll = rememberScrollState())
    }

    @Composable
    private fun Category(category: SettingsCategory, state: SettingsState = SettingsFixtures.allGood, highlight: SettingKey? = null) {
        SettingsCategoryScreen(
            category = category,
            state = state,
            slots = SettingsFixtures.slots(),
            actions = SettingsFixtures.actions,
            highlight = highlight,
            onBack = {},
            scroll = rememberScrollState(),
        )
    }

    @Test fun top() = shot("top-dark") { Top() }

    @Test fun topAttention() = shot("top-attention-dark") { Top(SettingsFixtures.attention) }

    @Test fun topLight() = shot("top-light", dark = false) { Top() }

    @Test fun topAttentionLight() = shot("top-attention-light", dark = false) { Top(SettingsFixtures.attention) }

    @Test fun topLargeFont() = shot("top-dark-font1.3", fontScale = 1.3f) { Top(SettingsFixtures.attention) }

    @Test fun searchMatches() = shot("search-ring-dark") { Top(query = "ring") }

    @Test fun searchSignOut() = shot("search-sign-out-dark") { Top(query = "sign out") }

    @Test fun searchNoMatch() = shot("search-none-dark") { Top(query = "xyzzy") }

    // Every screen is drawn on a 360 x 780 dp phone (see the class), so whatever does not fit shows as cut off.
    // The Hours screen and its editor are in HoursScreenshotTest.

    @Test fun ringing() = shot("ringing-dark") { Category(SettingsCategory.RINGING) }

    @Test fun ringingLight() = shot("ringing-light", dark = false) { Category(SettingsCategory.RINGING) }

    @Test fun ringingHighlighted() = shot("ringing-highlight-dark", settle = 500) { Category(SettingsCategory.RINGING, highlight = SettingKey.STAY_CONNECTED) }

    @Test fun phoneSetup() = shot("phone-setup-dark") { Category(SettingsCategory.PHONE_SETUP, SettingsFixtures.attention) }

    @Test fun phoneSetupAllGood() = shot("phone-setup-ready-dark") { Category(SettingsCategory.PHONE_SETUP) }

    @Test fun phoneSetupEveryRow() = shot("phone-setup-every-row-dark") { Category(SettingsCategory.PHONE_SETUP, SettingsFixtures.everyRow) }

    @Test fun blocked() = shot("blocked-dark") { Category(SettingsCategory.BLOCKED) }

    @Test fun account() = shot("account-dark") { Category(SettingsCategory.ACCOUNT) }

    @Test fun about() = shot("about-dark") { Category(SettingsCategory.ABOUT) }
}
