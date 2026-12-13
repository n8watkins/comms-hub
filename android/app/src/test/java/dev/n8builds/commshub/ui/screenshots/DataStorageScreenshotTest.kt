package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.PersonDeletion
import dev.n8builds.commshub.data.RetentionPeriod
import dev.n8builds.commshub.data.RetentionPreview
import dev.n8builds.commshub.ui.people.DeleteStep
import dev.n8builds.commshub.ui.people.PersonDeleteDialogs
import dev.n8builds.commshub.ui.people.PersonDeleteState
import dev.n8builds.commshub.ui.settings.DataStorageState
import dev.n8builds.commshub.ui.settings.RetentionChange
import dev.n8builds.commshub.ui.settings.RetentionChoiceDialog
import dev.n8builds.commshub.ui.settings.RetentionConfirmDialog
import dev.n8builds.commshub.ui.settings.RetentionKind
import dev.n8builds.commshub.ui.settings.SettingsCategory
import dev.n8builds.commshub.ui.settings.SettingsCategoryScreen
import dev.n8builds.commshub.ui.settings.SettingsFixtures
import dev.n8builds.commshub.ui.settings.SettingsListScreen
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Settings, Data and storage, and "Delete data" on the person screen, drawn with made-up data to
 * `app/build/screenshots/data-storage-*.png`: nothing chosen (the suggestion), periods chosen, the database near the
 * backup's limit (amber), the choice list, the "this deletes N" question and the person delete questions.
 * Dialogs are captured on their own, as the owner sees them over the screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class DataStorageScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private fun shot(name: String, fontScale: Float = 1f, dark: Boolean = true, dialog: Boolean = false, content: @Composable () -> Unit) {
        // A dialog is its own window and does not take the density of the content around it: set the system scale.
        if (dialog) org.robolectric.RuntimeEnvironment.setFontScale(fontScale)
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) { content() }
            }
        }
        rule.waitForIdle()
        val node = if (dialog) rule.onNode(isDialog()) else rule.onRoot()
        node.captureRoboImage("build/screenshots/data-storage-$name.png")
    }

    @Composable
    private fun Page(data: DataStorageState) {
        SettingsCategoryScreen(
            category = SettingsCategory.DATA_STORAGE,
            state = SettingsFixtures.allGood.copy(dataStorage = data),
            slots = SettingsFixtures.slots(data = data),
            actions = SettingsFixtures.actions,
            highlight = null,
            onBack = {},
            scroll = rememberScrollState(),
        )
    }

    @Test fun unset() = shot("unset-dark") { Page(SettingsFixtures.dataUnset) }

    @Test fun unsetLight() = shot("unset-light", dark = false) { Page(SettingsFixtures.dataUnset) }

    @Test fun unsetLargeFont() = shot("unset-dark-font1.3", fontScale = 1.3f) { Page(SettingsFixtures.dataUnset) }

    @Test fun set() = shot("set-dark") { Page(SettingsFixtures.dataSet) }

    @Test fun full() = shot("full-dark") { Page(SettingsFixtures.dataFull) }

    @Test fun loading() = shot("loading-dark") { Page(DataStorageState()) }

    @Test fun listAttention() = shot("list-attention-dark") {
        SettingsListScreen(state = SettingsFixtures.attention, query = "", onQueryChange = {}, onOpen = { _, _ -> }, onBack = {}, scroll = rememberScrollState())
    }

    @Test fun searchKeep() = shot("search-keep-dark") {
        SettingsListScreen(state = SettingsFixtures.everyRow, query = "keep", onQueryChange = {}, onOpen = { _, _ -> }, onBack = {}, scroll = rememberScrollState())
    }

    @Test fun choice() = shot("choice-dark", dialog = true) {
        RetentionChoiceDialog(RetentionKind.RECORDINGS, current = RetentionPeriod.FOREVER, recommended = RetentionPeriod.DAYS_90, onPick = {}, onDismiss = {})
    }

    @Test fun choiceLight() = shot("choice-light", dark = false, dialog = true) {
        RetentionChoiceDialog(RetentionKind.TRANSCRIPTS, current = RetentionPeriod.YEAR_1, recommended = RetentionPeriod.YEAR_1, onPick = {}, onDismiss = {})
    }

    @Test fun confirmSame() = shot("confirm-dark", dialog = true) {
        RetentionConfirmDialog(RetentionChange(RetentionPeriod.DAYS_90, RetentionPeriod.DAYS_90, RetentionPreview(14, 0, 3)), onConfirm = {}, onCancel = {})
    }

    @Test fun confirmBoth() = shot("confirm-both-dark-font1.3", fontScale = 1.3f, dialog = true) {
        RetentionConfirmDialog(RetentionChange(RetentionPeriod.DAYS_90, RetentionPeriod.YEAR_1, RetentionPreview(14, 0, 1)), onConfirm = {}, onCancel = {})
    }

    @Test fun personAsk() = shot("person-ask-dark", dialog = true) {
        PersonDeleteDialogs(PersonDeleteState(DeleteStep.ASK), who = "Alex Example", texts = false, onNext = {}, onDelete = {}, onCancel = {})
    }

    @Test fun personConfirm() = shot("person-confirm-dark", dialog = true) {
        PersonDeleteDialogs(PersonDeleteState(DeleteStep.CONFIRM), who = "Alex Example", texts = false, onNext = {}, onDelete = {}, onCancel = {})
    }

    @Test fun personDone() = shot("person-done-dark", dialog = true) {
        PersonDeleteDialogs(
            PersonDeleteState(DeleteStep.DONE, removed = PersonDeletion(4, 2, 3, 0, 1, 1, true)),
            who = "Alex Example", texts = false, onNext = {}, onDelete = {}, onCancel = {},
        )
    }
}
