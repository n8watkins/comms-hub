package dev.n8builds.commshub.ui.screenshots

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.BlockedNumber
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.blocked.BlockedNumbersScreen
import dev.n8builds.commshub.ui.blocked.BlockedNumbersSettingsRow
import dev.n8builds.commshub.ui.blocked.BlockedNumbersState
import dev.n8builds.commshub.ui.blocked.BlockedPhase
import dev.n8builds.commshub.ui.contacts.SaveContactButton
import dev.n8builds.commshub.ui.contacts.SaveContactContent
import dev.n8builds.commshub.ui.contacts.SaveContactState
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallDetailScreen
import dev.n8builds.commshub.ui.history.DetailState
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import java.time.Instant
import java.time.ZoneId
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Draws "Save as contact" and "Blocked numbers" with obviously fake data to PNGs under `app/build/screenshots`.
 * Nothing is compared; a test fails only when a screen cannot be drawn. Names are made up and numbers are 555-01xx.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class SaveBlockedScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val now = Instant.parse("2026-12-12T15:00:00Z")
    private val zone = ZoneId.of("UTC")

    private fun shot(name: String, fontScale: Float = 1f, dark: Boolean = true, content: @Composable () -> Unit) {
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) {
                    CompositionLocalProvider(LocalStartCall provides {}) { content() }
                }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/$name.png")
    }

    /** The sheet as ModalBottomSheet paints it: a surface under the content, bottom of a tall screen. */
    @Composable
    private fun Sheet(state: SaveContactState) {
        Surface(color = MaterialTheme.colorScheme.surfaceContainerLow) {
            SaveContactContent(number = "+15555550123", state = state, onName = {}, onCompany = {}, onSave = {}, onCancel = {})
        }
    }

    private val prefilled = SaveContactState(name = "Alex Example")

    @Test fun sheetDark() = shot("savecontact-sheet-dark") { Sheet(prefilled) }

    @Test fun sheetDarkFont13() = shot("savecontact-sheet-dark-font1.3", fontScale = 1.3f) { Sheet(prefilled.copy(company = "Example Co")) }

    @Test fun sheetFailedDark() =
        shot("savecontact-sheet-failed-dark", fontScale = 1.3f) {
            Sheet(prefilled.copy(error = HubError.Refused("needs_contacts_write", "x")))
        }

    @Test fun sheetEmptyNameDark() = shot("savecontact-sheet-empty-dark") { Sheet(SaveContactState(name = "")) }

    @Test fun sheetSavingDark() = shot("savecontact-sheet-saving-dark") { Sheet(prefilled.copy(busy = true)) }

    private val unknownCall = CallDetail(
        item = CallItem(
            id = "call-s1", from = "+15555550123", name = "Alex Example", kind = CallKind.ASSISTANT, startedAt = "2026-12-12T13:05:00Z",
            durationSecs = 120, audio = AudioStatus.NONE, gist = null, isSpam = false, seen = true,
        ),
        summary = "Alex asked for a quote on a kitchen job and wants a call back tomorrow.",
        nextStep = "Call Alex tomorrow.",
        facts = emptyList(),
        voicemailTranscript = null,
        transcript = emptyList(),
        inContacts = false,
        givenName = "Alex Example",
    )

    @Composable
    private fun Thread(call: CallDetail) {
        CallDetailScreen(
            state = DetailState.Loaded(call),
            player = null,
            playbackBlockedByCall = false,
            onBack = {},
            onRetry = {},
            onCallBack = {},
            extra = {
                BlockButton(number = "+15555550123", blocked = false, busy = false, onToggle = {}, pill = true)
                if (!call.inContacts) SaveContactButton(onClick = {})
            },
        )
    }

    @Test fun threadWithSaveDark() = shot("savecontact-thread-dark") { Thread(unknownCall) }

    @Test fun threadWithSaveDarkFont13() = shot("savecontact-thread-dark-font1.3", fontScale = 1.3f) { Thread(unknownCall) }

    @Test fun threadAfterSaveDark() = shot("savecontact-thread-saved-dark") { Thread(unknownCall.copy(inContacts = true)) }

    private val entries = listOf(
        BlockedNumber("+15555550101", "Robocaller", "2026-12-10T10:00:00Z", "2026-12-11T09:30:00Z", 4),
        BlockedNumber("+15555550102", null, "2026-12-03T10:00:00Z", "2026-12-03T10:00:00Z", 1),
        BlockedNumber("+15555550103", "Alex Example's old number, used for a long note that wraps onto a second line", "2025-11-20T10:00:00Z", null, 0),
    )

    @Composable
    private fun Blocked(state: BlockedNumbersState) {
        BlockedNumbersScreen(state = state, onBack = {}, onRetry = {}, onUnblock = {}, now = now, zone = zone)
    }

    private val loaded = BlockedNumbersState(phase = BlockedPhase.LOADED, items = entries)

    @Test fun blockedDark() = shot("blocked-list-dark") { Blocked(loaded) }

    @Test fun blockedDarkFont13() = shot("blocked-list-dark-font1.3", fontScale = 1.3f) { Blocked(loaded) }

    @Test fun blockedLight() = shot("blocked-list-light", dark = false) { Blocked(loaded) }

    @Test fun blockedEmptyDark() = shot("blocked-empty-dark") { Blocked(BlockedNumbersState(phase = BlockedPhase.LOADED)) }

    @Test fun blockedFailedDark() = shot("blocked-failed-dark") { Blocked(BlockedNumbersState(phase = BlockedPhase.FAILED, error = HubError.Unreachable)) }

    @Test fun blockedUnblockFailedDark() =
        shot("blocked-unblock-failed-dark") { Blocked(loaded.copy(error = HubError.NoNetwork, busy = setOf("+15555550102"))) }

    @Test fun settingsRowDark() = shot("blocked-settings-row-dark", fontScale = 1.3f) {
        Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh) { BlockedNumbersSettingsRow(onOpen = {}) }
    }
}
