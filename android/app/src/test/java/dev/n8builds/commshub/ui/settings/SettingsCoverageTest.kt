package dev.n8builds.commshub.ui.settings

import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createComposeRule
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Draws each category screen with every row it can have, and checks that its rows and [SettingsIndex] agree: every
 * key of the category has a row, every row's key is in the category, and nothing tappable sits outside a [Setting]
 * wrapper (apart from the back arrow). So a new setting cannot be added without being searchable.
 *
 * Blocked numbers is a whole screen of its own; its one index item is the screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h4000dp-xxhdpi")
class SettingsCoverageTest {
    @get:Rule val rule = createComposeRule()

    private val settingTag = SemanticsMatcher("has a setting tag") {
        it.config.getOrElseNullable(SemanticsProperties.TestTag) { null }?.startsWith(SETTING_TAG_PREFIX) == true
    }

    private fun check(category: SettingsCategory) {
        rule.setContent {
            CommsHubTheme(dark = true, dynamicColor = false) {
                SettingsCategoryScreen(
                    category = category,
                    state = SettingsFixtures.everyRow,
                    slots = SettingsFixtures.slots(),
                    actions = SettingsFixtures.actions,
                    highlight = null,
                    onBack = {},
                    scroll = rememberScrollState(),
                )
            }
        }
        rule.waitForIdle()
        val shown = rule.onAllNodes(settingTag, useUnmergedTree = true).fetchSemanticsNodes()
            .flatMap { node ->
                node.config[SemanticsProperties.TestTag].removePrefix(SETTING_TAG_PREFIX).split(',').map(SettingKey::valueOf)
            }
        assertEquals("rows on the $category screen", SettingsIndex.of(category).map { it.key }.toSet(), shown.toSet())
        assertEquals("a key drawn twice on the $category screen", shown.size, shown.toSet().size)

        val loose = rule.onAllNodes(
            hasClickAction() and !hasAnyAncestor(settingTag) and !settingTag and !hasAnyDescendant(hasContentDescription("Back")),
            useUnmergedTree = true,
        ).fetchSemanticsNodes()
        assertEquals("tappable rows outside a Setting wrapper on the $category screen", 0, loose.size)
    }

    @Test fun hours() = check(SettingsCategory.HOURS)

    @Test fun ringing() = check(SettingsCategory.RINGING)

    @Test fun phoneSetup() = check(SettingsCategory.PHONE_SETUP)

    @Test fun dataStorage() = check(SettingsCategory.DATA_STORAGE)

    @Test fun account() = check(SettingsCategory.ACCOUNT)

    @Test fun about() = check(SettingsCategory.ABOUT)

    @Test
    fun `blocked numbers is one item`() {
        assertEquals(listOf(SettingKey.BLOCKED_NUMBERS), SettingsIndex.of(SettingsCategory.BLOCKED).map { it.key })
    }
}
