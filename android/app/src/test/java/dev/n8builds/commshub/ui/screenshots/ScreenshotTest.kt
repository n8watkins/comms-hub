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
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.contacts.ContactSearchEntry
import dev.n8builds.commshub.ui.history.PlaybackPhase
import dev.n8builds.commshub.ui.history.PlayerState
import dev.n8builds.commshub.ui.keypad.KeypadSuggestion
import dev.n8builds.commshub.ui.meetings.Decision
import dev.n8builds.commshub.ui.meetings.DecisionFailure
import dev.n8builds.commshub.ui.meetings.MeetingsScreen
import dev.n8builds.commshub.ui.messages.MessageFilter
import dev.n8builds.commshub.ui.messages.MessagesScreen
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
import dev.n8builds.commshub.ui.call.PreviewRingingSettingsRows
import dev.n8builds.commshub.ui.setup.SetupScreen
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
        gist: String? = null,
    ) = CallItem(
        id = id, from = from, name = name, kind = kind, startedAt = at, durationSecs = secs, audio = audio,
        gist = gist, isSpam = false, seen = seen, recordingSecs = secs.takeIf { audio != AudioStatus.NONE },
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
                ContactSearchEntry(onClick = {})
                CallFilterChips(filter = filter, onChange = {})
            },
            show = filter::matches,
        )
    }

    @Test fun calls() = shot("calls-dark") { CallsScreen() }

    @Test fun callsLargeFont() = shot("calls-dark-font1.3", fontScale = 1.3f) { CallsScreen() }

    @Test fun callsLight() = shot("calls-light", dark = false) { CallsScreen() }

    @Test fun callsMissedFilter() = shot("calls-dark-missed", fontScale = 1f) { CallsScreen(CallFilter.MISSED) }

    @Composable
    private fun Keypad(dialed: String, suggestions: List<KeypadSuggestion> = emptyList()) {
        KeypadScreen(
            chrome = chrome(MainTab.KEYPAD),
            callerIdNumber = business,
            dialed = dialed,
            onDialedChange = {},
            onCall = {},
            suggestions = suggestions,
        )
    }

    private val suggested = listOf(
        KeypadSuggestion("Alex Example", "+15555550101"),
        KeypadSuggestion("Blake Sample", "+15555550103"),
        KeypadSuggestion("Casey Placeholder", "+15555550104"),
    )

    @Test fun keypadSuggestions() = shot("keypad-suggestions-dark") { Keypad("", suggested) }

    @Test fun keypadSuggestionsLargeFont() = shot("keypad-suggestions-dark-font1.3", fontScale = 1.3f) { Keypad("", suggested) }

    @Test fun keypadSuggestionsLight() = shot("keypad-suggestions-light", dark = false) { Keypad("", suggested) }

    @Test fun keypadEmpty() = shot("keypad-empty-dark") { Keypad("") }

    @Test fun keypadTyped() = shot("keypad-typed-dark") { Keypad("5555550123") }

    @Test fun keypadTypedLight() = shot("keypad-typed-light", dark = false) { Keypad("5555550123") }

    @Test fun keypadLongNumber() = shot("keypad-long-dark") { Keypad("+15555550123456") }

    @Test fun keypadLargeFont() = shot("keypad-typed-dark-font1.3", fontScale = 1.3f) { Keypad("5555550123") }

    @Test fun keypadLongLargeFont() = shot("keypad-long-dark-font1.3", fontScale = 1.3f) { Keypad("+15555550123456") }

    // Messages: the receptionist's conversations and voicemails as one inbox.
    private val messages = listOf(
        call("m1", CallKind.ASSISTANT, ago(0, 9, 12), "Alex Example", "+15555550101", false, gist = "Asked for a quote on next week's kitchen job and booked a call for tomorrow at 3:30 PM."),
        call("m2", CallKind.VOICEMAIL, ago(0, 8, 31), null, "+15555550111", false, AudioStatus.READY, "Hi, this is about the delivery window for Thursday. Please call me back when you get this, my number is on the card.", 27),
        call("m3", CallKind.ASSISTANT, ago(1, 16, 40), "Casey Placeholder", "+15555550104", false, gist = null),
        call("m4", CallKind.ASSISTANT, ago(1, 11, 20), "Blake Sample", "+15555550103", true, gist = "Wants to move the site walk-through to Friday morning and asked for a confirmation by email. Also asked whether the estimate includes the permit fees."),
        call("m5", CallKind.VOICEMAIL, ago(3, 12, 5), "Dana Demo", "+15555550106", true, AudioStatus.READY, "Just checking in, nothing urgent. Talk to you next week.", 18),
        call("m6", CallKind.ASSISTANT, ago(3, 9, 30), null, "+15555550112", true, gist = "Left a question about opening hours. The receptionist gave the hours and the address."),
        call("m7", CallKind.VOICEMAIL, ago(12, 10, 15), "Eli Fakename", "+15555550108", true, AudioStatus.READY, null, 9),
        call("m8", CallKind.ASSISTANT, ago(14, 9, 45), "Alexandria Examplesworth-Longname", "+15555550114", false, gist = "Asked about the schedule for the spring installation."),
    )

    @Composable
    private fun Messages(filter: MessageFilter = MessageFilter.ALL) {
        MessagesScreen(
            state = CallListState(items = messages, loadedOnce = true),
            filter = filter,
            onFilterChange = {},
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.MESSAGES),
            onRefresh = {},
            onLoadMore = {},
            onOpen = {},
            onSearch = {},
        )
    }

    @Test fun messages() = shot("messages-dark") { Messages() }

    @Test fun messagesVoicemailFilter() = shot("messages-voicemail-filter-dark") { Messages(MessageFilter.VOICEMAIL) }

    @Test fun messagesLargeFont() = shot("messages-dark-font1.3", fontScale = 1.3f) { Messages() }

    @Test fun messagesLight() = shot("messages-light", dark = false) { Messages() }

    private val contacts = ContactListState(
        contacts = listOf(
            ContactItem("k1", "Alex Example", "Example Co.", false, listOf("+15555550101")),
            ContactItem("k2", "Blake Sample", null, false, listOf("+15555550103", "+15555550113")),
            ContactItem("k3", "Casey Placeholder", "Placeholder LLC", true, listOf("+15555550104")),
            ContactItem("k4", "Dana Demo", null, false, listOf("+15555550106")),
            ContactItem("k5", "Eli Fakename", "Fakename and Sons", false, listOf("+15555550108")),
            ContactItem("k6", "Frankie Test", null, false, listOf("+15555550109")),
            ContactItem("k7", "Gale Longcompany", "Example International Holdings and Sons Limited", false, listOf("+15555550115", "+15555550116")),
        ),
        total = 7,
        loadedOnce = true,
    )

    @Composable
    private fun Contacts() {
        ContactListScreen(state = contacts, chrome = chrome(MainTab.CALLS), onQueryChange = {}, onRefresh = {}, onOpen = {})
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
            ringingRows = { PreviewRingingSettingsRows(ringtone = "Default (Example Tone)") },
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

    private val holds = listOf(
        meeting("h1", "Casey Placeholder", ahead(1, 13, 15), 15, "Follow-up on the invoice and a very long second sentence that has to be cut at two lines on a small phone", status = MeetingStatus.PENDING, number = "+15555550104"),
        meeting("h2", "Frankie Test", ahead(2, 10), 60, "Estimate at the shop", status = MeetingStatus.PENDING, kind = MeetingKind.IN_PERSON, number = "+15555550109"),
    )

    private val confirmed = listOf(
        meeting("m1", "Alex Example", ahead(0, 15, 30), 30, "Quote for next week's kitchen job", number = "+15555550101"),
        meeting("m2", "Blake Sample", ahead(1, 9), 60, "Walk through the site before the estimate", kind = MeetingKind.IN_PERSON, number = "+15555550103"),
        meeting("m4", "Dana Demo", ahead(4, 11), 45, null, number = null, callId = null),
    )

    @Composable
    private fun MeetingsView(state: MeetingsState = MeetingsState(items = holds + confirmed, loadedOnce = true)) {
        MeetingsScreen(
            state = state,
            listState = rememberLazyListState(),
            chrome = chrome(MainTab.MEETINGS),
            onRefresh = {},
            onOpenCall = {},
            onConfirm = {},
            onDecline = {},
        )
    }

    @Config(qualifiers = "w360dp-h1100dp-xxhdpi")
    @Test fun meetings() = shot("meetings-dark") { MeetingsView() }

    @Config(qualifiers = "w360dp-h1400dp-xxhdpi")
    @Test fun meetingsLargeFont() = shot("meetings-dark-font1.3", fontScale = 1.3f) { MeetingsView() }

    @Config(qualifiers = "w360dp-h1100dp-xxhdpi")
    @Test fun meetingsLight() = shot("meetings-light", dark = false) { MeetingsView() }

    @Config(qualifiers = "w360dp-h1100dp-xxhdpi")
    @Test fun meetingsDecisionFailed() = shot("meetings-dark-decision-failed") {
        MeetingsView(
            MeetingsState(
                items = holds + confirmed,
                loadedOnce = true,
                deciding = setOf("h2"),
                failure = DecisionFailure("h1", Decision.CONFIRM, HubError.Refused("google_refused", "Google did not accept the confirmation, so it is still a hold and no invitation was sent. Try again in a minute.")),
            ),
        )
    }

    @Test fun meetingsEmpty() = shot("meetings-empty-dark") { MeetingsView(MeetingsState(loadedOnce = true)) }

    // A receptionist conversation with a booking, and a voicemail, as the call screen shows them.
    private val thread = CallDetail(
        item = call("call-m1", CallKind.ASSISTANT, ago(0, 8, 5), "Alex Example", "+15555550101", audio = AudioStatus.READY, secs = 190),
        summary = "Alex asked for a quote on next week's kitchen job and booked a call for tomorrow afternoon. They prefer the phone and gave 555-0101 as the best number.",
        nextStep = "Call Alex tomorrow at 3:30 PM with the quote.",
        facts = listOf(CallFact("Best number", "(555) 555-0101"), CallFact("Job", "Kitchen, next week")),
        voicemailTranscript = null,
        transcript = listOf(
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Thanks for calling. How can I help?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Hi, it is Alex. I would like a quote for the kitchen job next week."),
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Happy to help. Is this the same kitchen you asked about in October?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Yes, same one. We decided to go ahead with the bigger layout."),
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Understood. I can book a call for you. Does tomorrow at 3:30 work?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "Yes, that works."),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "And please use this number, I will have my phone with me."),
            TranscriptLine(TranscriptLine.Speaker.RECEPTIONIST, "Done. You are booked for tomorrow at 3:30 PM, and you will get a confirmation. Anything else?"),
            TranscriptLine(TranscriptLine.Speaker.CALLER, "No, that is all. Thank you."),
        ),
        booking = confirmed[0].copy(startsAt = ahead(1, 15, 30)),
    )

    private val voicemailDetail = CallDetail(
        item = call("call-m2", CallKind.VOICEMAIL, ago(0, 8, 31), null, "+15555550111", audio = AudioStatus.READY, secs = 27),
        summary = null,
        nextStep = null,
        facts = emptyList(),
        voicemailTranscript = "Hi, this is about the delivery window for Thursday. Please call me back when you get this, my number is on the card.",
        transcript = emptyList(),
    )

    private val paused = PlayerState(phase = PlaybackPhase.PAUSED, positionMs = 18_000, durationMs = 190_000, earpieceAvailable = true)

    @Composable
    private fun Detail(call: CallDetail, player: PlayerState, summaryExpanded: Boolean = false) {
        CallDetailScreen(
            state = DetailState.Loaded(call),
            player = null,
            previewPlayer = player,
            playbackBlockedByCall = false,
            onBack = {},
            onRetry = {},
            onCallBack = {},
            summaryExpanded = summaryExpanded,
            extra = {
                BlockButton(number = "+15555550101", blocked = false, busy = false, onToggle = {}, pill = true)
            },
        )
    }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun thread() = shot("thread-dark") { Detail(thread, paused) }

    @Test fun threadSummaryOpen() = shot("thread-dark-summary-open") { Detail(thread, paused, summaryExpanded = true) }

    @Config(qualifiers = "w360dp-h1900dp-xxhdpi")
    @Test fun threadLargeFont() = shot("thread-dark-font1.3", fontScale = 1.3f) { Detail(thread, paused) }

    @Config(qualifiers = "w360dp-h1500dp-xxhdpi")
    @Test fun threadLight() = shot("thread-light", dark = false) { Detail(thread, paused) }

    @Test fun threadOnAPhone() = shot("thread-dark-phone-height") { Detail(thread, paused) }

    @Config(qualifiers = "w360dp-h780dp-xxhdpi")
    @Test fun voicemailDetail() = shot("voicemail-detail-dark") {
        Detail(voicemailDetail, PlayerState(phase = PlaybackPhase.PAUSED, positionMs = 0, durationMs = 27_000, earpieceAvailable = true))
    }

    @Config(qualifiers = "w360dp-h780dp-xxhdpi")
    @Test fun voicemailDetailLight() = shot("voicemail-detail-light", dark = false) {
        Detail(voicemailDetail, PlayerState(phase = PlaybackPhase.PAUSED, positionMs = 0, durationMs = 27_000, earpieceAvailable = true))
    }
}
