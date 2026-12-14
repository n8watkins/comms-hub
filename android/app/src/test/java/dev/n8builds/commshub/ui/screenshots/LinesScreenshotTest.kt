package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.call.CallDirection
import dev.n8builds.commshub.call.CallPhase
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.FromLine
import dev.n8builds.commshub.data.LineIconSet
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.ui.call.CallScreen
import dev.n8builds.commshub.ui.components.LocalLines
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.history.ListLoad
import dev.n8builds.commshub.ui.keypad.KeypadScreen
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

/**
 * The business lines on screen, with obviously fake data: the call list with both lines, the ring screen for each
 * line, the dial pad's "From" picker, and the same list and dial pad with one line (nothing line-related is drawn).
 * PNGs land under `app/build/screenshots`; nothing is compared.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class LinesScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val n8 = LineInfo("n8builds", "n8builds.dev", "0100", LineIconSet.N8, isDefault = true)
    private val tfp = LineInfo("techforpros", "techforpros.com", "0188", LineIconSet.TFP)
    private val both = listOf(n8, tfp)

    private fun shot(name: String, lines: List<LineInfo> = both, dark: Boolean = true, content: @Composable () -> Unit) {
        rule.setContent {
            CommsHubTheme(dark = dark, dynamicColor = false) {
                CompositionLocalProvider(LocalStartCall provides {}, LocalLines provides lines) { content() }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/$name.png")
    }

    private fun chrome(selected: MainTab) = TabChrome.standard(
        selected = selected,
        onSelect = {},
        setupItemsMissing = 0,
        onOpenSetup = {},
        activeCall = null,
        onReturnToCall = {},
        snackbarHostState = SnackbarHostState(),
    )

    private fun ago(days: Long, hours: Long = 0): String {
        val zone = ZoneId.systemDefault()
        val startOfToday = Instant.now().atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        return startOfToday.minus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).toString()
    }

    private fun call(id: String, kind: CallKind, at: String, name: String?, from: String, line: LineInfo?, seen: Boolean = true) = CallItem(
        id = id, from = from, name = name, kind = kind, startedAt = at, durationSecs = null, audio = AudioStatus.NONE,
        gist = null, isSpam = false, seen = seen, line = line,
    )

    private val calls = listOf(
        call("c1", CallKind.MISSED, ago(0, 9), "Alex Example", "+15555550101", tfp, seen = false),
        call("c2", CallKind.HUMAN, ago(0, 8), "Blake Sample", "+15555550103", n8),
        call("c3", CallKind.OUTGOING, ago(1, 15), "Casey Placeholder", "+15555550104", tfp),
        call("c4", CallKind.ASSISTANT, ago(1, 11), null, "+15555550105", n8),
        call("c5", CallKind.HUMAN, ago(2, 10), "Dana Demo", "+15555550106", null),
    )

    @Composable
    private fun Calls() {
        CallListScreen(
            state = CallListState(items = calls, load = ListLoad.IDLE, loadedOnce = true),
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.CALLS),
            onRefresh = {},
            onLoadMore = {},
            onOpen = {},
        )
    }

    @Test fun callsWithBothLines() = shot("lines-calls-both") { Calls() }

    @Test fun callsWithBothLinesLight() = shot("lines-calls-both-light", dark = false) { Calls() }

    @Test fun callsWithOneLineShowNoBadge() = shot("lines-calls-one-line", lines = listOf(n8)) { Calls() }

    private fun ringing(line: String?) = CallSession(
        localId = "l1",
        direction = CallDirection.INCOMING,
        remoteNumber = "+15555550101",
        remoteName = "Alex Example",
        phase = CallPhase.Ringing,
        lineId = line,
    )

    @Composable
    private fun Ring(call: CallSession) {
        CallScreen(
            call = call, nowMillis = 0, onAnswer = {}, onDecline = {}, onHangUp = {}, onMute = {},
            onToggleSpeaker = {}, onSelectEndpoint = {}, onDtmf = {},
        )
    }

    @Test fun ringOnTechForPros() = shot("lines-ring-techforpros") { Ring(ringing("techforpros")) }

    @Test fun ringOnN8() = shot("lines-ring-n8builds") { Ring(ringing("n8builds")) }

    @Test fun ringOnTechForProsLight() = shot("lines-ring-techforpros-light", dark = false) { Ring(ringing("techforpros")) }

    @Test fun ringWithOneLineShowsNoLine() = shot("lines-ring-one-line", lines = listOf(n8)) { Ring(ringing("n8builds")) }

    @Composable
    private fun Keypad(lines: List<LineInfo>, picked: String? = null) {
        KeypadScreen(
            chrome = chrome(MainTab.KEYPAD),
            callerIdNumber = "+15555550100",
            dialed = "5555550123",
            onDialedChange = {},
            onCall = {},
            lines = lines,
            fromLine = FromLine.selected(lines, picked),
            onPickLine = {},
        )
    }

    @Test fun fromPickerDefault() = shot("lines-from-picker-default") { Keypad(both) }

    @Test fun fromPickerOtherLine() = shot("lines-from-picker-techforpros") { Keypad(both, picked = "techforpros") }

    @Test fun fromPickerLight() = shot("lines-from-picker-light", dark = false) { Keypad(both, picked = "techforpros") }

    @Test fun keypadWithOneLineHasNoPicker() = shot("lines-keypad-one-line", lines = listOf(n8)) { Keypad(listOf(n8)) }
}
