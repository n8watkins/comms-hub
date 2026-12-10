package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallFact
import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.data.TranscriptLine
import dev.n8builds.commshub.ui.history.CallDetailScreen
import dev.n8builds.commshub.ui.history.DetailState
import dev.n8builds.commshub.ui.meetings.MeetingsScreen
import dev.n8builds.commshub.ui.meetings.MeetingsState
import dev.n8builds.commshub.system.Fix
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.contacts.ContactListScreen
import dev.n8builds.commshub.ui.contacts.ContactListState
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallFilter
import dev.n8builds.commshub.ui.history.CallFilterChips
import dev.n8builds.commshub.ui.history.CallListScreen
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.home.CallsHeader
import dev.n8builds.commshub.ui.home.HomeStatus
import dev.n8builds.commshub.ui.home.ReadyVia
import dev.n8builds.commshub.ui.keypad.KeypadScreen
import dev.n8builds.commshub.ui.setup.SetupScreen
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import dev.n8builds.commshub.ui.voicemail.VoicemailCard
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * Renders the main screens with obviously fake data to PNGs under `app/build/screenshots`, so a change to
 * the look can be seen without a phone. Nothing is compared; a test fails only when a screen cannot be drawn.
 *
 * The phone is 360 x 780 dp (a small phone) at 3x. Names are made up and numbers are in the 555-01xx range.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class ScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val business = "+15555550100"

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

    private fun chrome(selected: MainTab) = TabChrome.standard(
        selected = selected,
        onSelect = {},
        setupItemsMissing = 1,
        onOpenSetup = {},
        activeCall = null,
        onReturnToCall = {},
        snackbarHostState = SnackbarHostState(),
    )

    private fun ago(days: Long, hours: Long = 0, minutes: Long = 0): String {
        // Whole days back from the start of today in the test machine's zone, so the day headings are stable.
        val zone = ZoneId.systemDefault()
        val startOfToday = Instant.now().atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        return startOfToday.minus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).plus(minutes, ChronoUnit.MINUTES).toString()
    }

    private fun call(
        id: String,
        kind: CallKind,
        at: String,
        name: String? = null,
        from: String? = null,
        seen: Boolean = true,
        audio: AudioStatus = AudioStatus.NONE,
        words: String? = null,
        secs: Int? = null,
    ) = CallItem(
        id = id, from = from, name = name, kind = kind, startedAt = at, durationSecs = secs, audio = audio,
        gist = null, isSpam = false, seen = seen, recordingSecs = secs.takeIf { audio != AudioStatus.NONE },
        voicemailTranscript = words,
    )

    // Today is shifted to the start of the day plus a few hours, so it can sit in the "future" of now in the
    // early morning; the list still groups it under Today because grouping is by calendar day.
    private val calls = listOf(
        call("c1", CallKind.VOICEMAIL, ago(0, 9, 12), "Alex Example", "+15555550101", false, AudioStatus.READY, "Hi, it is Alex about the quote for next week. Please call me back when you can.", 42),
        call("c2", CallKind.MISSED, ago(0, 8, 31), null, "+15555550102", false),
        call("c3", CallKind.HUMAN, ago(1, 18, 39), "Blake Sample", "+15555550103"),
        call("c4", CallKind.OUTGOING, ago(1, 15, 5), "Casey Placeholder", "+15555550104"),
        call("c5", CallKind.ASSISTANT, ago(1, 11, 20), null, "+15555550105", true, AudioStatus.READY),
        call("c6", CallKind.MISSED, ago(1, 9, 2), "Dana Demo", "+15555550106", false),
        call("c7", CallKind.BLOCKED, ago(3, 13, 44), null, "+15555550107"),
        call("c8", CallKind.HUMAN, ago(12, 10, 15), "Eli Fakename", "+15555550108"),
    )

    private val callsState = CallListState(items = calls, load = dev.n8builds.commshub.ui.history.ListLoad.IDLE, loadedOnce = true)

    @Composable
    private fun CallsScreen(filter: CallFilter = CallFilter.ALL) {
        CallListScreen(
            state = callsState,
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.CALLS),
            onRefresh = {},
            onLoadMore = {},
            onOpen = {},
            header = {
                CallsHeader(
                    status = HomeStatus.Ready(ReadyVia.BACKGROUND_CONNECTION),
                    callerIdNumber = business,
                    setupItemsMissing = 1,
                    onRetry = {},
                    onOpenSetup = {},
                )
                CallFilterChips(filter = filter, onChange = {})
            },
            filter = filter,
        )
    }

    @Test fun calls() = shot("calls-dark") { CallsScreen() }

    @Test fun callsLargeFont() = shot("calls-dark-font1.3", fontScale = 1.3f) { CallsScreen() }

    @Test fun callsLight() = shot("calls-light", dark = false) { CallsScreen() }

    @Test fun callsMissedFilter() = shot("calls-dark-missed", fontScale = 1f) { CallsScreen(CallFilter.MISSED) }

    @Composable
    private fun Keypad(dialed: String) {
        KeypadScreen(
            chrome = chrome(MainTab.KEYPAD),
            callerIdNumber = business,
            dialed = dialed,
            onDialedChange = {},
            onCall = {},
        )
    }

    @Test fun keypadEmpty() = shot("keypad-empty-dark") { Keypad("") }

    @Test fun keypadTyped() = shot("keypad-typed-dark") { Keypad("5555550123") }

    @Test fun keypadTypedLight() = shot("keypad-typed-light", dark = false) { Keypad("5555550123") }

    @Test fun keypadLongNumber() = shot("keypad-long-dark") { Keypad("+15555550123456") }

    @Test fun keypadLargeFont() = shot("keypad-typed-dark-font1.3", fontScale = 1.3f) { Keypad("5555550123") }

    @Test fun keypadLongLargeFont() = shot("keypad-long-dark-font1.3", fontScale = 1.3f) { Keypad("+15555550123456") }

    @Composable
    private fun Voicemail() {
        val zone = ZoneId.systemDefault()
        val locale = Locale.US
        CallListScreen(
            state = CallListState(
                items = listOf(
                    calls[0],
                    call("v2", CallKind.VOICEMAIL, ago(1, 16, 40), null, "+15555550111", false, AudioStatus.READY, null, 9),
                    call("v3", CallKind.VOICEMAIL, ago(3, 12, 5), "Blake Sample", "+15555550103", true, AudioStatus.READY, "Just checking in, nothing urgent.", 18),
                ),
                loadedOnce = true,
            ),
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.VOICEMAIL),
            onRefresh = {},
            onLoadMore = {},
            onOpen = {},
            row = { c, _, _, _ ->
                VoicemailCard(c, HistoryText.timeOfDay(c.startedAt, zone, locale), onClick = {}, onMarkHeard = {})
            },
        )
    }

    @Test fun voicemail() = shot("voicemail-dark") { Voicemail() }

    @Test fun voicemailLargeFont() = shot("voicemail-dark-font1.3", fontScale = 1.3f) { Voicemail() }

    private val contacts = ContactListState(
        contacts = listOf(
            ContactItem("k1", "Alex Example", "Example Co.", false, listOf("+15555550101")),
            ContactItem("k2", "Blake Sample", null, false, listOf("+15555550103", "+15555550113")),
            ContactItem("k3", "Casey Placeholder", "Placeholder LLC", true, listOf("+15555550104")),
            ContactItem("k4", "Dana Demo", null, false, listOf("+15555550106")),
            ContactItem("k5", "Eli Fakename", "Fakename and Sons", false, listOf("+15555550108")),
            ContactItem("k6", "Frankie Test", null, false, listOf("+15555550109")),
        ),
        total = 6,
        loadedOnce = true,
    )

    @Composable
    private fun Contacts() {
        ContactListScreen(state = contacts, chrome = chrome(MainTab.CONTACTS), onQueryChange = {}, onRefresh = {}, onOpen = {})
    }

    @Test fun contacts() = shot("contacts-dark") { Contacts() }

    @Test fun contactsLargeFont() = shot("contacts-dark-font1.3", fontScale = 1.3f) { Contacts() }

    @Composable
    private fun Setup() {
        SetupScreen(
            requirements = listOf(
                RequirementState(Requirement.NOTIFICATIONS, true, false, Fix.Permission("p")),
                RequirementState(Requirement.MICROPHONE, true, false, Fix.Permission("p")),
                RequirementState(Requirement.FULL_SCREEN, false, false, Fix.Permission("p")),
                RequirementState(Requirement.BLUETOOTH, false, true, Fix.Permission("p")),
                RequirementState(Requirement.BATTERY, false, false, Fix.Permission("p")),
            ),
            pushConfigured = true,
            stayConnected = true,
            onStayConnectedChange = {},
            account = AppSession("t", "d", "alex@example.com", business),
            onFix = {},
            onSignOut = {},
            onBack = {},
            versionText = "Version 0.1.4 (5)",
        )
    }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun setup() = shot("setup-dark") { Setup() }

    @Config(qualifiers = "w360dp-h1900dp-xxhdpi")
    @Test fun setupLargeFont() = shot("setup-dark-font1.3", fontScale = 1.3f) { Setup() }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun setupLight() = shot("setup-light", dark = false) { Setup() }

    // Meetings: starts are whole days ahead of the start of today, so the day headings are stable.
    private fun ahead(days: Long, hours: Long, minutes: Long = 0): String {
        val zone = ZoneId.systemDefault()
        val startOfToday = Instant.now().atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        return startOfToday.plus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).plus(minutes, ChronoUnit.MINUTES).toString()
    }

    private fun meeting(
        id: String,
        name: String,
        start: String?,
        minutes: Long?,
        reason: String?,
        status: MeetingStatus = MeetingStatus.CONFIRMED,
        kind: MeetingKind = MeetingKind.CALL,
        number: String? = null,
        callId: String? = "call-$id",
    ) = Meeting(
        id = id, status = status, kind = kind, startsAt = start,
        endsAt = if (start != null && minutes != null) Instant.parse(start).plus(minutes, ChronoUnit.MINUTES).toString() else null,
        guestName = name, reason = reason, callId = callId, callerNumber = number,
    )

    private val meetings = listOf(
        meeting("m1", "Alex Example", ahead(0, 15, 30), 30, "Quote for next week's kitchen job", number = "+15555550101"),
        meeting("m2", "Blake Sample", ahead(1, 9), 60, "Walk through the site before the estimate", kind = MeetingKind.IN_PERSON, number = "+15555550103"),
        meeting("m3", "Casey Placeholder", ahead(1, 13, 15), 15, "Follow-up on the invoice and a very long second sentence that has to be cut at two lines on a small phone", status = MeetingStatus.PENDING, number = "+15555550104"),
        meeting("m4", "Dana Demo", ahead(4, 11), 45, null, number = null, callId = null),
        meeting("m5", "", null, null, "Caller left no name", status = MeetingStatus.PENDING, number = "+15555550107"),
    )

    @Composable
    private fun MeetingsView(state: MeetingsState = MeetingsState(items = meetings, loadedOnce = true)) {
        MeetingsScreen(
            state = state,
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.CALLS),
            onRefresh = {},
            onOpenCall = {},
            header = {
                CallsHeader(
                    status = HomeStatus.Ready(ReadyVia.BACKGROUND_CONNECTION),
                    callerIdNumber = business,
                    setupItemsMissing = 1,
                    onRetry = {},
                    onOpenSetup = {},
                )
                CallFilterChips(filter = CallFilter.MEETINGS, onChange = {})
            },
        )
    }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun meetings() = shot("meetings-dark") { MeetingsView() }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun meetingsLargeFont() = shot("meetings-dark-font1.3", fontScale = 1.3f) { MeetingsView() }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun meetingsLight() = shot("meetings-light", dark = false) { MeetingsView() }

    @Test fun meetingsEmpty() = shot("meetings-empty-dark") { MeetingsView(MeetingsState(loadedOnce = true)) }

    private val detail = CallDetail(
        item = call("call-m1", CallKind.ASSISTANT, ago(0, 8, 5), "Alex Example", "+15555550101", secs = 190),
        summary = "Alex asked for a quote on next week's kitchen job and booked a call for tomorrow afternoon. They prefer the phone and gave 555-0101 as the best number.",
        nextStep = "Call Alex tomorrow at 3:30 PM with the quote.",
        facts = listOf(CallFact("Best number", "(555) 555-0101"), CallFact("Job", "Kitchen, next week")),
        voicemailTranscript = null,
        transcript = listOf(
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Thanks for calling. How can I help?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Hi, it is Alex. I would like a quote for the kitchen job next week."),
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "I can book a call for you. Does tomorrow at 3:30 work?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Yes, that works."),
        ),
        booking = meetings[0].copy(startsAt = ahead(1, 15, 30)),
    )

    @Composable
    private fun Detail(expanded: Boolean) {
        CallDetailScreen(
            state = DetailState.Loaded(detail),
            player = null,
            playbackBlockedByCall = false,
            onBack = {},
            onRetry = {},
            onCallBack = {},
            transcriptExpanded = expanded,
        )
    }

    @Config(qualifiers = "w360dp-h900dp-xxhdpi")
    @Test fun detailFolded() = shot("detail-summary-dark") { Detail(false) }

    @Config(qualifiers = "w360dp-h1300dp-xxhdpi")
    @Test fun detailOpen() = shot("detail-summary-open-dark") { Detail(true) }

    @Config(qualifiers = "w360dp-h1600dp-xxhdpi")
    @Test fun detailOpenLargeFont() = shot("detail-summary-open-dark-font1.3", fontScale = 1.3f) { Detail(true) }

    @Config(qualifiers = "w360dp-h1300dp-xxhdpi")
    @Test fun detailLight() = shot("detail-summary-light", dark = false) { Detail(false) }
}
