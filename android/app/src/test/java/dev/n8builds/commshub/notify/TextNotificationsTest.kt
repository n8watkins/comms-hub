package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.data.TextingFixtures
import dev.n8builds.commshub.data.TextingFixtures.ALEX
import dev.n8builds.commshub.data.TextingFixtures.TEXT_ID
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The text push: parsing, the notification decision, the handler, the tap target and the badge. */
class TextNotificationsTest {

    private val push = HubPush.Text(TEXT_ID)
    private val incoming = TextingFixtures.text(words = "Hi, is Tuesday\nstill good?")

    @Test
    fun `a text push is read, a broken one is not`() {
        assertEquals(push, HubPushParser.parse(mapOf("hub_event" to "text", "text_id" to TEXT_ID)))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "text", "text_id" to "t_short")))
        assertNull(HubPushParser.parse(mapOf("hub_event" to "text")))
    }

    @Test
    fun `an incoming text shows the contact name and the words on one line`() {
        val decision = NotificationDecisions.text(push, true, true, true, incoming, "Alex Example")
        assertEquals(NotifyDecision.Show(TextContent(TEXT_ID, ALEX, "Alex Example", "Hi, is Tuesday still good?")), decision)
    }

    @Test
    fun `without a name the number is shown`() {
        val decision = NotificationDecisions.text(push, true, true, true, incoming, null) as NotifyDecision.Show
        assertEquals("(555) 555-0123", decision.content.who)
    }

    @Test
    fun `a failed fetch still notifies, generically`() {
        assertEquals(NotifyDecision.Show(TextContent(TEXT_ID, null, null, null)), NotificationDecisions.text(push, true, true, true, null, null))
    }

    @Test
    fun `nothing shows while texting is off, signed out, notifications off or already read`() {
        assertEquals(NotifyDecision.Skip(SkipReason.TEXTING_OFF), NotificationDecisions.text(push, true, true, false, incoming, null))
        assertEquals(NotifyDecision.Skip(SkipReason.SIGNED_OUT), NotificationDecisions.text(push, true, false, true, incoming, null))
        assertEquals(NotifyDecision.Skip(SkipReason.NOT_ALLOWED), NotificationDecisions.text(push, false, true, true, incoming, null))
        assertEquals(NotifyDecision.Skip(SkipReason.ALREADY_READ), NotificationDecisions.text(push, true, true, true, incoming.copy(read = true), null))
        val outgoing = TextingFixtures.text(direction = TextDirection.OUTGOING)
        assertEquals(NotifyDecision.Skip(SkipReason.ALREADY_READ), NotificationDecisions.text(push, true, true, true, outgoing, null))
    }

    // The handler.

    private val posted = mutableListOf<TextContent>()
    private var texting = true
    private var allowed = true
    private var fetched = 0
    private var named = 0
    private var revoked = 0
    private var textAnswer: HubResult<TextMessage> = HubResult.Ok(incoming)

    private fun handler() = HubPushHandler(
        session = { TEST_SESSION },
        notificationsAllowed = { allowed },
        callDetail = { _, _ -> HubResult.Failed(HubError.Unreachable) },
        upcoming = { HubResult.Failed(HubError.Unreachable) },
        post = object : HubPushHandler.Poster {
            override fun message(content: MessageContent) = Unit
            override fun hold(content: HoldContent) = Unit
            override fun text(content: TextContent) {
                posted += content
            }
        },
        onSessionRevoked = { revoked++ },
        fetchTimeoutMs = 1_000,
        textingOn = { texting },
        text = { _: AppSession, _: String -> fetched++; textAnswer },
        nameFor = { _: AppSession, _: String -> named++; HubResult.Ok("Alex Example") },
    )

    @Test
    fun `a text is fetched, named and posted`() = runTest {
        handler().handle(push)
        assertEquals(listOf(TextContent(TEXT_ID, ALEX, "Alex Example", "Hi, is Tuesday still good?")), posted)
    }

    @Test
    fun `while texting is off nothing texting is asked`() = runTest {
        texting = false
        handler().handle(push)
        assertEquals(0, fetched)
        assertEquals(0, named)
        assertTrue(posted.isEmpty())
    }

    @Test
    fun `notifications off, nothing is fetched`() = runTest {
        allowed = false
        handler().handle(push)
        assertEquals(0, fetched)
        assertTrue(posted.isEmpty())
    }

    @Test
    fun `switched off between the push and the fetch, nothing shows`() = runTest {
        textAnswer = HubResult.Failed(HubError.Refused("texting_off", "Texting is off."))
        handler().handle(push)
        assertTrue(posted.isEmpty())
        assertEquals(0, named)
    }

    @Test
    fun `a revoked session posts nothing and signs out`() = runTest {
        textAnswer = HubResult.Failed(HubError.SessionRevoked)
        handler().handle(push)
        assertTrue(posted.isEmpty())
        assertEquals(1, revoked)
    }

    @Test
    fun `a failed fetch posts a generic notification`() = runTest {
        textAnswer = HubResult.Failed(HubError.NoNetwork)
        handler().handle(push)
        assertEquals(listOf(TextContent(TEXT_ID, null, null, null)), posted)
    }

    @Test
    fun `a tap opens the person, or the texts when the number is unknown`() {
        assertEquals(OpenTarget.Texts(ALEX), NotificationOpens.targetOf("text", null, null, ALEX))
        assertEquals(OpenTarget.Texts(null), NotificationOpens.targetOf("text", null, null, null))
        assertEquals(OpenTarget.Texts(null), NotificationOpens.targetOf("text", null, null, "javascript:alert(1)"))
    }

    @Test
    fun `the Messages badge counts texts only while texting is on`() {
        val counts = CountsParser.parse("""{"counts":{"messages":2,"meetings":1,"texts":3}}""")!!
        assertEquals(UnreadCounts(2, 1, 3), counts)
        assertEquals(5, counts.messagesBadge(texting = true))
        assertEquals(2, counts.messagesBadge(texting = false))
        // A server without texts in its counts: none.
        assertEquals(UnreadCounts(2, 1, 0), CountsParser.parse("""{"counts":{"messages":2,"meetings":1}}"""))
        assertNull(CountsParser.parse("""{"counts":{"messages":2,"meetings":1,"texts":"many"}}"""))
    }
}
