package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.Conversation
import dev.n8builds.commshub.data.HistoryCall
import dev.n8builds.commshub.data.HistoryItem
import dev.n8builds.commshub.data.Person
import dev.n8builds.commshub.data.PersonContact
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextError
import dev.n8builds.commshub.data.TextMedia
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.data.TextStatus
import dev.n8builds.commshub.notify.UnreadCounts
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.contacts.SaveContactButton
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallDetailScreen
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.history.DetailState
import dev.n8builds.commshub.ui.messages.MessageFilter
import dev.n8builds.commshub.ui.people.FeedLoad
import dev.n8builds.commshub.ui.people.PersonCallButton
import dev.n8builds.commshub.ui.people.PersonScreen
import dev.n8builds.commshub.ui.people.PersonState
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.texts.ComposeBlock
import dev.n8builds.commshub.ui.texts.ComposeBox
import dev.n8builds.commshub.ui.texts.ConversationsState
import dev.n8builds.commshub.ui.texts.InboxScreen
import dev.n8builds.commshub.ui.texts.OutgoingText
import dev.n8builds.commshub.ui.texts.PersonBottomBar
import dev.n8builds.commshub.ui.texts.SendFailure
import dev.n8builds.commshub.ui.texts.SmsParts
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.temporal.ChronoUnit

/**
 * The person history and the texting screens (texting is hidden in the app until the server switches it on), drawn to
 * PNGs under `app/build/screenshots` like [ScreenshotTest]. Fake people and 555-01xx numbers only.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class PersonTextsScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val number = "+15555550123"
    private val now: Instant = Instant.now().truncatedTo(ChronoUnit.DAYS).plus(15, ChronoUnit.HOURS)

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

    private fun ago(minutes: Long) = now.minus(minutes, ChronoUnit.MINUTES).toString()

    private var ids = 0
    private fun id() = "t_" + (++ids).toString(16).padStart(32, '0')

    private fun text(words: String, minutesAgo: Long, outgoing: Boolean = false, status: TextStatus? = null, error: TextError? = null, media: TextMedia? = null) =
        TextMessage(
            id = id(),
            direction = if (outgoing) TextDirection.OUTGOING else TextDirection.INCOMING,
            number = number,
            text = words,
            media = media,
            status = status ?: if (outgoing) TextStatus.DELIVERED else TextStatus.RECEIVED,
            error = error,
            at = ago(minutesAgo),
            sentAt = null,
            deliveredAt = null,
            parts = 1,
            read = true,
        ).let { HistoryItem.Text(it.at, it) }

    private fun call(id: String, kind: CallKind, minutesAgo: Long, secs: Int?, summary: String? = null) =
        HistoryItem.Call(ago(minutesAgo), HistoryCall(id, kind, kind == CallKind.OUTGOING, secs, summary))

    private val alex = Person(number, "Alex Example", PersonContact("Alex Example", "Example Plumbing", false), blocked = false, optedOut = false)
    private val stranger = Person(number, null, null, blocked = false, optedOut = null)

    private val callsOnly = listOf(
        call("c5", CallKind.OUTGOING, 30, 184),
        call("c4", CallKind.ASSISTANT, 95, 132, "Asked for a quote on a bathroom remodel and wants a call back before Friday."),
        call("c3", CallKind.MISSED, 60 * 20, null),
        call("c2", CallKind.VOICEMAIL, 60 * 26, 41, "Left a voicemail about the delivery window for Thursday."),
        call("c1", CallKind.HUMAN, 60 * 24 * 4, 305),
    )

    private val mixed = listOf(
        text("Perfect, see you then.", 12),
        text("Yes, Tuesday at 10 works. I'll bring the tile samples.", 20, outgoing = true),
        text("Hi, is Tuesday still good?\nThe side gate will be open.", 26),
        call("c5", CallKind.OUTGOING, 60 * 3, 184),
        call("c4", CallKind.ASSISTANT, 60 * 19, 132, "Asked for a quote on a bathroom remodel and wants a call back before Friday."),
        text("Picture message", 60 * 19 + 5, media = TextMedia(2, listOf("image/jpeg"))),
        call("c3", CallKind.MISSED, 60 * 26, null),
    )

    @Composable
    private fun Person(
        state: PersonState,
        texting: Boolean,
        outgoing: List<OutgoingText> = emptyList(),
        draft: String = "",
        block: ComposeBlock? = null,
        actions: @Composable () -> Unit = {
            BlockButton(number = number, blocked = false, busy = false, onToggle = {}, pill = true)
        },
    ) {
        PersonScreen(
            number = number,
            state = state,
            outgoing = outgoing,
            texting = texting,
            onBack = {},
            onOpenCall = {},
            onLoadOlder = {},
            onRetry = {},
            onRefresh = {},
            onRetrySend = {},
            onSendAgain = {},
            actions = actions,
            bottomBar = {
                PersonBottomBar(
                    callButton = { PersonCallButton(number, state.person?.name ?: "this number", wide = !texting, onCall = {}) },
                    compose = if (texting) ({ ComposeBox(draft = draft, onDraftChange = {}, onSend = {}, block = block) }) else null,
                )
            },
            listState = rememberLazyListState(),
            now = now,
        )
    }

    private fun state(person: Person, items: List<HistoryItem>, texting: Boolean, next: String? = null) =
        PersonState(person = person, texting = texting, items = items, nextCursor = next, load = FeedLoad.IDLE)

    @Test fun historyCallsOnly() = shot("person-history-calls-only-dark") {
        Person(state(stranger, callsOnly, texting = false), texting = false) {
            BlockButton(number = number, blocked = false, busy = false, onToggle = {}, pill = true)
            SaveContactButton(onClick = {})
        }
    }

    // Every pill a stranger's screen can have, on a server with "delete this person's data".
    @Test fun historyDeletePill() = shot("person-history-delete-pill-dark") {
        Person(state(stranger, callsOnly, texting = false), texting = false) {
            BlockButton(number = number, blocked = false, busy = false, onToggle = {}, pill = true)
            SaveContactButton(onClick = {})
            dev.n8builds.commshub.ui.people.PersonDeleteButton(busy = false, onClick = {})
        }
    }

    @Test fun historyMixed() = shot("person-history-mixed-dark") { Person(state(alex, mixed, texting = true), texting = true) }

    @Test fun historyMixedLight() = shot("person-history-mixed-light", dark = false) { Person(state(alex, mixed, texting = true), texting = true) }

    @Test fun historyMixedLargeFont() = shot("person-history-mixed-dark-font1.3", fontScale = 1.3f) {
        Person(state(alex, mixed, texting = true), texting = true)
    }

    /** The route shows Block and Save contact only once the person loaded. */
    @Test fun historyLoading() = shot("person-history-loading-dark") { Person(PersonState(), texting = false) {} }

    @Test fun threadSendStates() = shot("person-thread-send-states-dark") {
        val items = listOf(
            text("Can you also look at the fence?", 50, outgoing = true, status = TextStatus.FAILED, error = TextError("40002", "The carrier blocked the message as spam.")),
            text("Running 10 minutes late.", 70, outgoing = true, status = TextStatus.UNCONFIRMED),
            text("Thanks, see you Tuesday.", 90),
            text("Sure, 10 works.", 95, outgoing = true, status = TextStatus.DELIVERED),
        )
        val outgoing = listOf(
            OutgoingText("l3", number, "On my way now.", "k3", ago(1)),
            OutgoingText("l2", number, "The tile samples are in the truck.", "k2", ago(3), failure = SendFailure.Unknown(offline = true)),
            OutgoingText(
                "l1", number, "Can you send a photo of the gate?", "k1", ago(5),
                failure = SendFailure.Refused("number_cap_reached", "You texted this number 10 times in the last hour. Try again later."),
            ),
        )
        Person(state(alex, items, texting = true), texting = true, outgoing = outgoing)
    }

    @Test fun composeNearLimit() = shot("person-compose-near-limit-dark") {
        val draft = "Hi Alex, here is the plan for Tuesday. We start at 10 with the tile in the main bathroom, then the vanity. " +
            "The plumber comes at 1 to move the drain, so the water is off from 1 to about 3. Please keep the side gate open. " +
            "If the samples look wrong in daylight we can swap them before Thursday. The grout color is the warm gray we talked about. " +
            "Parking: we will use the street, not the driveway. Invoice for the deposit is in your email. Text me with any questions at all. " +
            "One more thing: the old vanity goes to the curb on Friday, so leave it."
        check(SmsParts.count(draft).let { SmsParts.showCounter(it) && it.fits })
        Person(state(alex, mixed.take(3), texting = true), texting = true, draft = draft)
    }

    @Test fun optedOut() = shot("person-opted-out-dark") {
        Person(state(alex.copy(optedOut = true), mixed.take(3), texting = true), texting = true, block = ComposeBlock.OPTED_OUT)
    }

    @Test fun blocked() = shot("person-blocked-dark") {
        Person(state(alex.copy(blocked = true), mixed.take(3), texting = true), texting = true, block = ComposeBlock.BLOCKED) {
            BlockButton(number = number, blocked = true, busy = false, onToggle = {}, pill = true)
        }
    }

    private fun convo(n: Int, name: String?, words: String, minutesAgo: Long, unread: Int = 0, outgoing: Boolean = false, optedOut: Boolean = false): Conversation {
        val to = "+1555555010$n"
        val last = TextMessage(id(), if (outgoing) TextDirection.OUTGOING else TextDirection.INCOMING, to, words, null,
            if (outgoing) TextStatus.DELIVERED else TextStatus.RECEIVED, null, ago(minutesAgo), null, null, 1, unread == 0)
        return Conversation(to, name, name?.let { PersonContact(it, null, false) }, last, unread, optedOut, blocked = false)
    }

    private val conversations = listOf(
        convo(1, "Alex Example", "Hi, is Tuesday still good? The side gate will be open.", 8, unread = 2),
        convo(2, null, "Yes, I can send the photos tonight.", 65, outgoing = true),
        convo(3, "Casey Placeholder", "Thanks for the quick quote!", 60 * 22),
        convo(4, "Jordan Sample", "STOP", 60 * 30, optedOut = true),
    )

    private fun message(id: String, kind: CallKind, minutesAgo: Long, name: String?, from: String, gist: String?) = CallItem(
        id, from, name, kind, ago(minutesAgo), 64, if (kind == CallKind.VOICEMAIL) AudioStatus.READY else AudioStatus.NONE, gist,
        isSpam = false, seen = true, recordingSecs = if (kind == CallKind.VOICEMAIL) 21 else null,
        voicemailTranscript = if (kind == CallKind.VOICEMAIL) "Hi, this is about the delivery window for Thursday." else null,
    )

    @Composable
    private fun Inbox(filter: MessageFilter) {
        InboxScreen(
            messages = CallListState(
                items = listOf(
                    message("m1", CallKind.ASSISTANT, 30, "Sam Example", "+15555550111", "Asked for a quote on next week's kitchen job."),
                    message("m2", CallKind.VOICEMAIL, 60 * 21, null, "+15555550112", null),
                ),
                loadedOnce = true,
            ),
            conversations = ConversationsState(items = conversations, loadedOnce = true),
            filter = filter,
            onFilterChange = {},
            listState = rememberLazyListState(),
            chrome = TabChrome.standard(
                selected = MainTab.MESSAGES,
                onSelect = {},
                setupItemsMissing = 0,
                onOpenSetup = {},
                activeCall = null,
                onReturnToCall = {},
                snackbarHostState = SnackbarHostState(),
                badges = UnreadCounts(messages = 0, meetings = 0, texts = 2),
                texting = true,
            ),
            onRefresh = {},
            onLoadMore = {},
            onOpenMessage = {},
            onOpenPerson = {},
            onSearch = {},
        )
    }

    @Test fun conversationsList() = shot("texts-conversations-dark") { Inbox(MessageFilter.TEXTS) }

    @Test fun conversationsListLargeFont() = shot("texts-conversations-dark-font1.3", fontScale = 1.3f) { Inbox(MessageFilter.TEXTS) }

    @Test fun inboxAll() = shot("texts-inbox-all-dark") { Inbox(MessageFilter.ALL) }

    /** The call screen's header leads to the person history. */
    @Test fun callScreenHistoryLink() = shot("person-call-screen-entry-dark") {
        val item = message("m1", CallKind.ASSISTANT, 30, "Alex Example", number, "Asked for a quote on a bathroom remodel.")
        CallDetailScreen(
            state = DetailState.Loaded(CallDetail(item, "Asked for a quote on a bathroom remodel.", null, emptyList(), null, emptyList())),
            player = null,
            playbackBlockedByCall = false,
            onBack = {},
            onRetry = {},
            onCallBack = {},
            onOpenPerson = {},
        )
    }
}
