package dev.n8builds.commshub.ui.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallFact
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.TranscriptLine
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.contacts.SaveContactButton
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallDetailScreen
import dev.n8builds.commshub.ui.history.DetailState
import dev.n8builds.commshub.ui.history.PlaybackPhase
import dev.n8builds.commshub.ui.history.PlayerState
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Draws the call screen for each kind of call with obviously fake data to PNGs under `app/build/screenshots`
 * (`detail-*`). Nothing is compared; a test fails only when a screen cannot be drawn. Numbers are 555-01xx.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class CallDetailPolishScreenshotTest {
    @get:Rule val rule = createComposeRule()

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

    private fun item(
        id: String,
        kind: CallKind,
        name: String? = "Alex Example",
        from: String? = "+15555550101",
        audio: AudioStatus = AudioStatus.NONE,
        secs: Int? = null,
    ) = CallItem(
        id = id, from = from, name = name, kind = kind, startedAt = "2026-12-12T15:05:00Z", durationSecs = secs, audio = audio,
        gist = null, isSpam = false, seen = true, recordingSecs = secs.takeIf { audio != AudioStatus.NONE },
    )

    private fun detail(
        item: CallItem,
        summary: String? = null,
        nextStep: String? = null,
        facts: List<CallFact> = emptyList(),
        words: String? = null,
        transcript: List<TranscriptLine> = emptyList(),
        blocked: Boolean = false,
        inContacts: Boolean = true,
    ) = CallDetail(item, summary, nextStep, facts, words, transcript, blocked = blocked, inContacts = inContacts, givenName = item.name)

    private val missed = detail(item("c1", CallKind.MISSED, secs = null))
    private val unknownMissed = detail(item("c1b", CallKind.MISSED, name = null, from = "+15555550177"), inContacts = false)

    private val receptionist = detail(
        item("c2", CallKind.ASSISTANT, audio = AudioStatus.READY, secs = 190),
        summary = "Alex asked for a quote on next week's kitchen job and booked a call for tomorrow afternoon. They prefer the phone.",
        nextStep = "Call Alex tomorrow at 3:30 PM with the quote.",
        facts = listOf(CallFact("Best number", "(555) 555-0101"), CallFact("Job", "Kitchen, next week")),
        transcript = listOf(
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Thanks for calling. How can I help?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Hi, it is Alex. I would like a quote for the kitchen job next week."),
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Happy to help. Does tomorrow at 3:30 work for a call?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Yes, that works. Thank you."),
        ),
    )

    private val voicemail = detail(
        item("c3", CallKind.VOICEMAIL, audio = AudioStatus.READY, secs = 27),
        words = "Hi, this is about the delivery window for Thursday. Please call me back when you get this.",
    )

    private val unknownReceptionist = detail(
        item("c4", CallKind.ASSISTANT, name = null, from = "+15555550123", secs = 120),
        summary = "The caller asked for a quote on a kitchen job and wants a call back tomorrow.",
        nextStep = "Call back tomorrow.",
        transcript = listOf(
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Thanks for calling. How can I help?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "I would like a quote for a kitchen job."),
        ),
        inContacts = false,
    )

    private val blockedCall = detail(item("c5", CallKind.BLOCKED, name = "Robocaller", from = "+15555550199"), blocked = true)

    private val paused = PlayerState(phase = PlaybackPhase.PAUSED, positionMs = 18_000, durationMs = 190_000, earpieceAvailable = true)

    @Composable
    private fun Detail(call: CallDetail) {
        val number = call.item.from.orEmpty()
        CallDetailScreen(
            state = DetailState.Loaded(call),
            player = null,
            previewPlayer = paused,
            playbackBlockedByCall = false,
            onBack = {},
            onRetry = {},
            onCallBack = {},
            summaryExpanded = false,
            extra = {
                BlockButton(number = number, blocked = call.blocked, busy = false, onToggle = {}, pill = true)
                if (!call.inContacts) SaveContactButton(onClick = {})
            },
        )
    }

    @Test fun missedDark() = shot("detail-missed-dark") { Detail(missed) }

    @Test fun missedFont13() = shot("detail-missed-dark-font1.3", fontScale = 1.3f) { Detail(missed) }

    @Test fun missedLight() = shot("detail-missed-light", dark = false) { Detail(missed) }

    @Test fun missedUnknownSaveDark() = shot("detail-missed-unknown-save-dark") { Detail(unknownMissed) }

    @Config(qualifiers = "w360dp-h1100dp-xxhdpi")
    @Test fun receptionistDark() = shot("detail-receptionist-dark") { Detail(receptionist) }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun receptionistFont13() = shot("detail-receptionist-dark-font1.3", fontScale = 1.3f) { Detail(receptionist) }

    @Test fun voicemailDark() = shot("detail-voicemail-dark") { Detail(voicemail) }

    @Config(qualifiers = "w360dp-h1100dp-xxhdpi")
    @Test fun unknownSaveDark() = shot("detail-unknown-save-dark") { Detail(unknownReceptionist) }

    @Test fun blockedDark() = shot("detail-blocked-dark") { Detail(blockedCall) }
}
