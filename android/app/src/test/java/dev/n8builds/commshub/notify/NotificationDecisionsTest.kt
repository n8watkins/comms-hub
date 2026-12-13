package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallDetail
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.data.MeetingKind
import dev.n8builds.commshub.data.MeetingStatus
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationDecisionsTest {

    private val message = HubPush.Message("call-1", voicemail = false)
    private val voicemail = HubPush.Message("call-2", voicemail = true)
    private val hold = HubPush.MeetingHold("bk_1", "call-1")

    @Test
    fun `nothing is shown while notifications are off or signed out`() {
        assertEquals(NotifyDecision.Skip(SkipReason.NOT_ALLOWED), NotificationDecisions.message(message, false, true, detail()))
        assertEquals(NotifyDecision.Skip(SkipReason.SIGNED_OUT), NotificationDecisions.message(message, true, false, detail()))
        assertEquals(NotifyDecision.Skip(SkipReason.NOT_ALLOWED), NotificationDecisions.hold(hold, false, true, listOf(meeting())))
        assertEquals(NotifyDecision.Skip(SkipReason.SIGNED_OUT), NotificationDecisions.hold(hold, true, false, listOf(meeting())))
    }

    @Test
    fun `a message says who and the receptionist's summary`() {
        val decision = NotificationDecisions.message(message, true, true, detail(name = "Sam Example", summary = "Wants a quote\nfor the kitchen."))
        assertEquals(NotifyDecision.Show(MessageContent("call-1", false, "Sam Example", "Wants a quote for the kitchen.")), decision)
    }

    @Test
    fun `without a name the number is shown as the app shows it`() {
        val decision = NotificationDecisions.message(message, true, true, detail(name = null)) as NotifyDecision.Show
        assertEquals("(555) 555-0100", decision.content.who)
    }

    @Test
    fun `a voicemail shows its words`() {
        val detail = detail(kind = CallKind.VOICEMAIL, summary = null, transcript = "Hi, call me back please.")
        val decision = NotificationDecisions.message(voicemail, true, true, detail) as NotifyDecision.Show
        assertTrue(decision.content.voicemail)
        assertEquals("Hi, call me back please.", decision.content.summary)
    }

    @Test
    fun `a long summary is cut to one line`() {
        val long = "word ".repeat(60)
        val decision = NotificationDecisions.message(message, true, true, detail(summary = long)) as NotifyDecision.Show
        val summary = decision.content.summary!!
        assertTrue(summary.length <= NotificationDecisions.SUMMARY_CHARS + 1)
        assertTrue(summary.endsWith("…"))
    }

    @Test
    fun `a message already read in the app or the Hub is not shown`() {
        assertEquals(NotifyDecision.Skip(SkipReason.ALREADY_READ), NotificationDecisions.message(message, true, true, detail(seen = true)))
    }

    @Test
    fun `a failed fetch still notifies, with generic text`() {
        assertEquals(NotifyDecision.Show(MessageContent("call-1", false, null, null)), NotificationDecisions.message(message, true, true, null))
        assertEquals(NotifyDecision.Show(MessageContent("call-2", true, null, null)), NotificationDecisions.message(voicemail, true, true, null))
        assertEquals(NotifyDecision.Show(HoldContent("bk_1", "call-1", null, null, null)), NotificationDecisions.hold(hold, true, true, null))
    }

    @Test
    fun `a waiting hold says who, when and why`() {
        val decision = NotificationDecisions.hold(hold, true, true, listOf(meeting(id = "other"), meeting()))
        assertEquals(NotifyDecision.Show(HoldContent("bk_1", "call-1", "Sam Example", "2026-12-14T17:30:00Z", "Kitchen quote")), decision)
    }

    @Test
    fun `a hold with an unreadable time has none`() {
        val decision = NotificationDecisions.hold(hold, true, true, listOf(meeting(startsAt = "soon"))) as NotifyDecision.Show
        assertNull(decision.content.startsAt)
    }

    @Test
    fun `a hold already decided or gone is not shown`() {
        assertEquals(NotifyDecision.Skip(SkipReason.ALREADY_DECIDED), NotificationDecisions.hold(hold, true, true, listOf(meeting(status = MeetingStatus.CONFIRMED))))
        assertEquals(NotifyDecision.Skip(SkipReason.ALREADY_DECIDED), NotificationDecisions.hold(hold, true, true, emptyList()))
    }

    @Test
    fun `a confirm from the notification turns into its outcome`() {
        assertEquals(HoldOutcome.Confirmed, NotificationDecisions.confirmed(HubResult.Ok(meeting(status = MeetingStatus.CONFIRMED))))
        assertEquals(HoldOutcome.AlreadyDecided(null), NotificationDecisions.confirmed(HubResult.Ok(meeting(status = MeetingStatus.OTHER))))
        assertEquals(
            HoldOutcome.AlreadyDecided("It was already declined. Nothing was changed."),
            NotificationDecisions.confirmed(HubResult.Failed(HubError.Refused("already_decided", "It was already declined. Nothing was changed."))),
        )
        assertEquals(HoldOutcome.AlreadyDecided(null), NotificationDecisions.confirmed(HubResult.Failed(HubError.Refused("no_booking", ""))))
        assertEquals(HoldOutcome.SignedOut, NotificationDecisions.confirmed(HubResult.Failed(HubError.SessionRevoked)))
        assertEquals(HoldOutcome.Failed(null, offline = true), NotificationDecisions.confirmed(HubResult.Failed(HubError.NoNetwork)))
        assertEquals(
            HoldOutcome.Failed("Google did not accept it.", offline = false),
            NotificationDecisions.confirmed(HubResult.Failed(HubError.Refused("google_refused", "Google did not accept it."))),
        )
        assertEquals(HoldOutcome.Failed(null, offline = false), NotificationDecisions.confirmed(HubResult.Failed(HubError.Unreachable)))
    }

    @Test
    fun `a decision in the app ends the notification only when the server answered it`() {
        assertTrue(NotificationDecisions.settlesHold(HubResult.Ok(meeting(status = MeetingStatus.CONFIRMED))))
        assertTrue(NotificationDecisions.settlesHold(HubResult.Failed(HubError.Refused("already_decided", ""))))
        assertTrue(NotificationDecisions.settlesHold(HubResult.Failed(HubError.Refused("no_booking", ""))))
        assertFalse(NotificationDecisions.settlesHold(HubResult.Failed(HubError.Refused("google_refused", ""))))
        assertFalse(NotificationDecisions.settlesHold(HubResult.Failed(HubError.NoNetwork)))
        assertFalse(NotificationDecisions.settlesHold(HubResult.Failed(HubError.SessionRevoked)))
    }

    @Test
    fun `only a failed confirm brings the buttons back`() {
        assertTrue(NotificationDecisions.keepsActions(HoldOutcome.Failed(null, offline = true)))
        assertFalse(NotificationDecisions.keepsActions(HoldOutcome.Confirming))
        assertFalse(NotificationDecisions.keepsActions(HoldOutcome.Confirmed))
        assertFalse(NotificationDecisions.keepsActions(HoldOutcome.AlreadyDecided(null)))
        assertFalse(NotificationDecisions.keepsActions(HoldOutcome.SignedOut))
    }

    private fun detail(
        name: String? = "Sam Example",
        kind: CallKind = CallKind.ASSISTANT,
        summary: String? = "Wants a quote.",
        transcript: String? = null,
        seen: Boolean = false,
    ) = CallDetail(
        item = CallItem(
            id = "call-1",
            from = "+15555550100",
            name = name,
            kind = kind,
            startedAt = "2026-12-12T17:00:00Z",
            durationSecs = 60,
            audio = AudioStatus.READY,
            gist = null,
            isSpam = false,
            seen = seen,
        ),
        summary = summary,
        nextStep = null,
        facts = emptyList(),
        voicemailTranscript = transcript,
        transcript = emptyList(),
    )

    private fun meeting(
        id: String = "bk_1",
        status: MeetingStatus = MeetingStatus.PENDING,
        startsAt: String? = "2026-12-14T17:30:00Z",
    ) = Meeting(
        id = id,
        status = status,
        kind = MeetingKind.CALL,
        startsAt = startsAt,
        endsAt = null,
        guestName = "Sam Example",
        reason = "Kitchen quote",
        callId = "call-1",
        callerNumber = "+15555550100",
    )
}
