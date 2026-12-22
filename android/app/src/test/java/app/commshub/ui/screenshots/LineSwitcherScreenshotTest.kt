package app.commshub.ui.screenshots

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
import app.commshub.data.AudioStatus
import app.commshub.data.CallItem
import app.commshub.data.CallKind
import app.commshub.data.FromLine
import app.commshub.data.LineFilter
import app.commshub.data.LineInfo
import app.commshub.data.Meeting
import app.commshub.data.MeetingKind
import app.commshub.data.MeetingStatus
import app.commshub.ui.components.LineSwitcher
import app.commshub.ui.components.LineSwitcherMode
import app.commshub.ui.components.LineIcons
import app.commshub.ui.components.LocalLines
import app.commshub.ui.contacts.ContactSearchEntry
import app.commshub.ui.dialer.LocalStartCall
import app.commshub.ui.history.CallFilter
import app.commshub.ui.history.CallFilterChips
import app.commshub.ui.history.CallListScreen
import app.commshub.ui.history.CallListState
import app.commshub.ui.keypad.KeypadScreen
import app.commshub.ui.keypad.KeypadSuggestion
import app.commshub.ui.meetings.MeetingsScreen
import app.commshub.ui.meetings.MeetingsState
import app.commshub.ui.messages.MessageFilter
import app.commshub.ui.messages.MessagesScreen
import app.commshub.ui.shell.MainTab
import app.commshub.ui.shell.TabChrome
import app.commshub.ui.theme.CommsHubTheme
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

    private val main = LineInfo("main", "My line", "0100", LineIcons.GENERIC, isDefault = true)
    private val second = LineInfo("second", "Second line", "0188", null)
    private val both = listOf(main, second)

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
    private fun Keypad(lines: List<LineInfo>, picked: String? = "second", menu: Boolean = false) {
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
        rule.onAllNodesWithContentDescription("Calling from Second line, 0188. Change line").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun keypadTwoLinesCommon() {
        shot("keypad-two-lines-common") { Keypad(both) }
        assertNoScroll()
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadOtherLine() {
        shot("keypad-two-lines-small-main") { Keypad(both, picked = "main") }
        rule.onAllNodesWithContentDescription("Calling from My line, 0100. Change line").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadMenuOpen() = shot("keypad-menu-open-small") { Keypad(both, menu = true) }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadLight() = shot("keypad-two-lines-small-light", dark = false) { Keypad(both) }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun keypadOneLine() {
        shot("keypad-one-line-small", lines = listOf(main)) { Keypad(listOf(main), picked = null) }
        assertNoScroll()
        rule.onAllNodesWithContentDescription("Calling from My line, 0100. Change line").assertCountEquals(0)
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
        item("c1", CallKind.MISSED, ago(0, 9), "Alex Example", "+15555550101", second, seen = false),
        item("c2", CallKind.HUMAN, ago(0, 8), "Blake Sample", "+15555550103", main),
        item("c3", CallKind.OUTGOING, ago(1, 15), "Casey Placeholder", "+15555550104", second),
        item("c4", CallKind.MISSED, ago(1, 11), "Dana Demo", "+15555550106", main),
        item("c5", CallKind.HUMAN, ago(2, 10), "Eli Fakename", "+15555550108", second),
        item("c6", CallKind.OUTGOING, ago(2, 9), "Alexandria Examplesworth-Longname", "+15555550103", main),
    )

    private val messages = listOf(
        item("m1", CallKind.ASSISTANT, ago(0, 9), "Alex Example", "+15555550101", second, seen = false, gist = "Asked for a quote on next week's job and booked a call for tomorrow at 3:30 PM."),
        item("m2", CallKind.VOICEMAIL, ago(0, 8), "Blake Sample", "+15555550103", main, seen = false, voicemail = "Hi, about the delivery window for Thursday. Please call me back."),
        item("m3", CallKind.ASSISTANT, ago(1, 16), "Casey Placeholder", "+15555550104", main, gist = "Wants to move the walk-through to Friday morning."),
        item("m4", CallKind.VOICEMAIL, ago(1, 11), "Dana Demo", "+15555550106", second, voicemail = "Just checking in, nothing urgent."),
        item("m5", CallKind.ASSISTANT, ago(2, 10), "Eli Fakename", "+15555550108", second, gist = "Asked about opening hours and the address."),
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
        shot("calls-filtered-common") { Calls("second") }
        rule.onAllNodesWithContentDescription("Filter by line: Second line, 0188").assertCountEquals(1)
        rule.onAllNodesWithContentDescription("Call Blake Sample").assertCountEquals(0)
        rule.onAllNodesWithContentDescription("Call Alex Example").assertCountEquals(1)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun callsFilteredSmall() = shot("calls-filtered-small") { Calls("main") }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun callsMenuOpen() = shot("calls-menu-open-common") { Calls("second", menu = true) }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun callsOneLineHasNoControl() {
        shot("calls-one-line-common", lines = listOf(main)) {
            CallListScreen(
                state = CallListState(items = calls.map { it.copy(line = main) }, loadedOnce = true),
                listState = rememberLazyListState(),
                chrome = chrome(MainTab.CALLS) { LineSwitcher(listOf(main), null, LineSwitcherMode.FILTER, onSelect = {}) },
                onRefresh = {}, onLoadMore = {}, onOpen = {},
            )
        }
        rule.onAllNodesWithContentDescription("Filter by line: All lines").assertCountEquals(0)
    }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun messagesAll() = shot("messages-all-common") { Messages(null) }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun messagesFiltered() {
        shot("messages-filtered-common") { Messages("second") }
        rule.onAllNodesWithContentDescription("Call Casey Placeholder").assertCountEquals(0)
    }

    @Test @Config(qualifiers = "w360dp-h740dp-xxhdpi")
    fun messagesFilteredSmall() = shot("messages-filtered-small") { Messages("main") }

    @Test @Config(qualifiers = "w411dp-h914dp-420dpi")
    fun filterWithNothingLeftSaysSo() {
        shot("calls-filtered-empty-common") {
            CallListScreen(
                state = CallListState(items = calls.filter { it.line?.id == "main" }, loadedOnce = true),
                listState = rememberLazyListState(),
                chrome = filterChrome(MainTab.CALLS, "second"),
                show = { LineFilter.matches(it, "second") },
                filteredEmpty = app.commshub.R.string.filter_empty_line_calls,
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
                    meeting("m1", "Alex Example", ahead(0, 15), 30, "Quote for next week's kitchen job", second),
                    meeting("m2", "Blake Sample", ahead(1, 9), 60, "Walk through the site before the estimate", main, kind = MeetingKind.IN_PERSON),
                ),
                loadedOnce = true,
            ),
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.MEETINGS) {},
            onRefresh = {}, onOpenCall = {}, onConfirm = {}, onDecline = {},
        )
    }
}
