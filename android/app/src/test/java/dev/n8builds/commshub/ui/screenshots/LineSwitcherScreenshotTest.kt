package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.FromLine
import dev.n8builds.commshub.data.LineFilter
import dev.n8builds.commshub.data.LineIconSet
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.ui.components.LineSwitcher
import dev.n8builds.commshub.ui.components.LineSwitcherMode
import dev.n8builds.commshub.ui.components.LocalLines
import dev.n8builds.commshub.ui.contacts.ContactSearchEntry
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallFilter
import dev.n8builds.commshub.ui.history.CallFilterChips
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.keypad.KeypadScreen
import dev.n8builds.commshub.ui.keypad.KeypadSuggestion
import dev.n8builds.commshub.ui.meetings.MeetingsScreen
import dev.n8builds.commshub.ui.meetings.MeetingsState
import dev.n8builds.commshub.ui.messages.MessageFilter
import dev.n8builds.commshub.ui.messages.MessagesScreen
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * The line control in the top bar (the dial pad's "From" line and the Calls / Messages filter) and the line tile after
 * the name on the cards, at a common phone (411x914 dp, 1080x2400 px) and a small one (360x740 dp). Obviously fake data.
 * PNGs land under `app/build/screenshots/line-switcher`; nothing is compared, but the keypad tests assert nothing scrolls.
 */
@RunWith(RobolectricTestRunner::class)
class LineSwitcherScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val n8 = LineInfo("n8builds", "N8 Builds", "0100", LineIconSet.N8, isDefault = true)
    private val tfp = LineInfo("techforpros", "Tech for Pros", "0188", LineIconSet.TFP)
    private val both = listOf(n8, tfp)

    private fun shot(name: String, lines: List<LineInfo> = both, dark: Boolean = true, content: @Composable () -> Unit) {
        rule.setContent {
            CommsHubTheme(dark = dark, dynamicColor = false) {
                CompositionLocalProvider(LocalStartCall provides {}, LocalLines provides lines) { content() }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/line-switcher/$name.png")
    }

    private fun chrome(tab: MainTab, actions: @Composable () -> Unit) = TabChrome.standard(
        selected = tab, onSelect = {}, setupItemsMissing = 0, onOpenSetup = {}, activeCall = null, onReturnToCall = {},
        snackbarHostState = SnackbarHostState(), topBarActions = actions,
    )

    // ---- keypad ---------------------------------------------------------------------------------------------

    private val suggested = listOf(
        KeypadSuggestion("Alex Example", "+15555550101"),
        KeypadSuggestion("Blake Sample", "+15555550103"),
        KeypadSuggestion("Casey Placeholder", "+15555550104"),
    )

    @Composable
    private fun Keypad(lines: List<LineInfo>, picked: String? = "techforpros", menu: Boolean = false) {
        val from = FromLine.selected(lines, picked)
        KeypadScreen(
            chrome = chrome(MainTab.KEYPAD) {
                LineSwitcher(lines, from?.id, LineSwitcherMode.FROM, onSelect = {}, expandedInitially = menu)
            },
            callerIdNumber = "+15555550100",
            dialed = "5555550123",
            onDialedChange = {},
            onCall = {},
            suggestions = suggested,
            lines = lines,
        )
    }

    private fun assertNoScroll() {
        assertTrue("Something on the keypad scrolls", rule.onAllNodes(hasScrollAction()).fetchSemanticsNodes().isEmpty())
        rule.onNodeWithText("Call").assertIsDisplayed()
        val root = rule.onRoot().getUnclippedBoundsInRoot()
        val call = rule.onNodeWithText("Call").getUnclippedBoundsInRoot()
        assertTrue("Call button must sit inside the screen", call.bottom <= root.bottom)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadTwoLinesSmall() {
        shot("keypad-two-lines-small") { Keypad(both) }
        assertNoScroll()
        rule.onAllNodesWithContentDescription("Calling from Tech for Pros, 0188. Change line").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun keypadTwoLinesCommon() {
        shot("keypad-two-lines-common") { Keypad(both) }
        assertNoScroll()
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadOtherLine() {
        shot("keypad-two-lines-small-n8") { Keypad(both, picked = "n8builds") }
        rule.onAllNodesWithContentDescription("Calling from N8 Builds, 0100. Change line").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadMenuOpen() = shot("keypad-menu-open-small") { Keypad(both, menu = true) }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadLight() = shot("keypad-two-lines-small-light", dark = false) { Keypad(both) }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadOneLine() {
        shot("keypad-one-line-small", lines = listOf(n8)) { Keypad(listOf(n8), picked = null) }
        assertNoScroll()
        rule.onAllNodesWithContentDescription("Calling from N8 Builds, 0100. Change line").assertCountEquals(0)
    }

    /** A 600 dp phone: no scroll, and the key letters are left off once the keys are under 56 dp. */
    @Test @Config(qualifiers = "w360dp-h600dp-xxhdpi")
    fun keypadVeryShortPhone() {
        shot("keypad-two-lines-600dp") { Keypad(both) }
        assertNoScroll()
        rule.onAllNodesWithText("ABC").assertCountEquals(0)
    }

    // ---- calls and messages ----------------------------------------------------------------------------------

    private fun ago(days: Long, hours: Long = 0): String {
        val zone = ZoneId.systemDefault()
        val startOfToday = Instant.now().atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        return startOfToday.minus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).toString()
    }

    private fun ahead(days: Long, hours: Long = 0): String {
        val zone = ZoneId.systemDefault()
        val startOfToday = Instant.now().atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        return startOfToday.plus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).toString()
    }

    private fun item(id: String, kind: CallKind, at: String, name: String?, from: String, line: LineInfo?, seen: Boolean = true, gist: String? = null, voicemail: String? = null) = CallItem(
        id = id, from = from, name = name, kind = kind, startedAt = at, durationSecs = null,
        audio = if (kind == CallKind.VOICEMAIL) AudioStatus.READY else AudioStatus.NONE,
        gist = gist, isSpam = false, seen = seen, line = line, voicemailTranscript = voicemail,
        recordingSecs = if (kind == CallKind.VOICEMAIL) 21 else null,
    )

    private val calls = listOf(
        item("c1", CallKind.MISSED, ago(0, 9), "Alex Example", "+15555550101", tfp, seen = false),
        item("c2", CallKind.HUMAN, ago(0, 8), "Blake Sample", "+15555550103", n8),
        item("c3", CallKind.OUTGOING, ago(1, 15), "Casey Placeholder", "+15555550104", tfp),
        item("c4", CallKind.MISSED, ago(1, 11), "Dana Demo", "+15555550106", n8),
        item("c5", CallKind.HUMAN, ago(2, 10), "Eli Fakename", "+15555550108", tfp),
        item("c6", CallKind.OUTGOING, ago(2, 9), "Alexandria Examplesworth-Longname", "+15555550103", n8),
    )

    private val messages = listOf(
        item("m1", CallKind.ASSISTANT, ago(0, 9), "Alex Example", "+15555550101", tfp, seen = false, gist = "Asked for a quote on next week's job and booked a call for tomorrow at 3:30 PM."),
        item("m2", CallKind.VOICEMAIL, ago(0, 8), "Blake Sample", "+15555550103", n8, seen = false, voicemail = "Hi, about the delivery window for Thursday. Please call me back."),
        item("m3", CallKind.ASSISTANT, ago(1, 16), "Casey Placeholder", "+15555550104", n8, gist = "Wants to move the walk-through to Friday morning."),
        item("m4", CallKind.VOICEMAIL, ago(1, 11), "Dana Demo", "+15555550106", tfp, voicemail = "Just checking in, nothing urgent."),
        item("m5", CallKind.ASSISTANT, ago(2, 10), "Eli Fakename", "+15555550108", tfp, gist = "Asked about opening hours and the address."),
    )

    private fun filterChrome(tab: MainTab, selected: String?, menu: Boolean = false) =
        chrome(tab) { LineSwitcher(both, selected, LineSwitcherMode.FILTER, onSelect = {}, expandedInitially = menu) }

    @Composable
    private fun Calls(selected: String?, menu: Boolean = false) {
        CallListScreen(
            state = CallListState(items = calls, loadedOnce = true),
            listState = rememberLazyListState(),
            chrome = filterChrome(MainTab.CALLS, selected, menu),
            header = { ContactSearchEntry(onClick = {}); CallFilterChips(filter = CallFilter.ALL, onChange = {}) },
            show = { LineFilter.matches(it, selected) },
            onRefresh = {}, onLoadMore = {}, onOpen = {},
        )
    }

    @Composable
    private fun Messages(selected: String?) {
        MessagesScreen(
            state = CallListState(items = messages, loadedOnce = true),
            filter = MessageFilter.ALL,
            onFilterChange = {},
            listState = rememberLazyListState(),
            chrome = filterChrome(MainTab.MESSAGES, selected),
            onRefresh = {}, onLoadMore = {}, onOpen = {}, onSearch = {},
            lineFilter = selected,
        )
    }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun callsAll() {
        shot("calls-all-common") { Calls(null) }
        rule.onAllNodesWithContentDescription("Filter by line: All lines").assertCountEquals(1)
        rule.onAllNodesWithContentDescription("Call Eli Fakename").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun callsFiltered() {
        shot("calls-filtered-common") { Calls("techforpros") }
        rule.onAllNodesWithContentDescription("Filter by line: Tech for Pros, 0188").assertCountEquals(1)
        rule.onAllNodesWithContentDescription("Call Blake Sample").assertCountEquals(0)
        rule.onAllNodesWithContentDescription("Call Alex Example").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun callsFilteredSmall() = shot("calls-filtered-small") { Calls("n8builds") }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun callsMenuOpen() = shot("calls-menu-open-common") { Calls("techforpros", menu = true) }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun callsOneLineHasNoControl() {
        shot("calls-one-line-common", lines = listOf(n8)) {
            CallListScreen(
                state = CallListState(items = calls.map { it.copy(line = n8) }, loadedOnce = true),
                listState = rememberLazyListState(),
                chrome = chrome(MainTab.CALLS) { LineSwitcher(listOf(n8), null, LineSwitcherMode.FILTER, onSelect = {}) },
                onRefresh = {}, onLoadMore = {}, onOpen = {},
            )
        }
        rule.onAllNodesWithContentDescription("Filter by line: All lines").assertCountEquals(0)
    }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun messagesAll() = shot("messages-all-common") { Messages(null) }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun messagesFiltered() {
        shot("messages-filtered-common") { Messages("techforpros") }
        rule.onAllNodesWithContentDescription("Call Casey Placeholder").assertCountEquals(0)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun messagesFilteredSmall() = shot("messages-filtered-small") { Messages("n8builds") }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun filterWithNothingLeftSaysSo() {
        shot("calls-filtered-empty-common") {
            CallListScreen(
                state = CallListState(items = calls.filter { it.line?.id == "n8builds" }, loadedOnce = true),
                listState = rememberLazyListState(),
                chrome = filterChrome(MainTab.CALLS, "techforpros"),
                show = { LineFilter.matches(it, "techforpros") },
                filteredEmpty = dev.n8builds.commshub.R.string.filter_empty_line_calls,
                onRefresh = {}, onLoadMore = {}, onOpen = {},
            )
        }
        rule.onAllNodesWithText("No calls on this line").assertCountEquals(1)
    }

    // ---- meetings -------------------------------------------------------------------------------------------

    private fun meeting(id: String, name: String, start: String, minutes: Long, reason: String?, line: LineInfo?, kind: MeetingKind = MeetingKind.CALL) = Meeting(
        id = id, status = MeetingStatus.CONFIRMED, kind = kind, startsAt = start,
        endsAt = Instant.parse(start).plus(minutes, ChronoUnit.MINUTES).toString(),
        guestName = name, reason = reason, callId = "call-$id", callerNumber = "+15555550101", line = line,
    )

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun meetingsCard() = shot("meetings-common") {
        MeetingsScreen(
            state = MeetingsState(
                items = listOf(
                    meeting("m1", "Alex Example", ahead(0, 15), 30, "Quote for next week's kitchen job", tfp),
                    meeting("m2", "Blake Sample", ahead(1, 9), 60, "Walk through the site before the estimate", n8, kind = MeetingKind.IN_PERSON),
                ),
                loadedOnce = true,
            ),
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.MEETINGS) {},
            onRefresh = {}, onOpenCall = {}, onConfirm = {}, onDecline = {},
        )
    }
}
