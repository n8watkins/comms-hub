package dev.n8builds.commshub.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class CallReducerTest {

    private fun reduce(vararg events: CallEvent, start: CallSession? = null): CallSession? =
        events.fold(start) { state, event -> CallReducer.reduce(state, event) }

    private val push = CallEvent.IncomingPush(
        localId = "local-1",
        pushCallId = "push-1",
        pushMetadata = "{}",
        callerName = null,
        callerNumber = "+15555550123",
    )

    private val invite = CallEvent.IncomingInvite(
        localId = "ignored-for-push-call",
        telnyxCallId = "telnyx-1",
        callerName = "Jane Doe",
        callerNumber = "+15555550123",
    )

    @Test
    fun `push call rings and waits for its invite`() {
        val state = reduce(push)!!
        assertEquals(CallPhase.Ringing, state.phase)
        assertTrue(state.isWaitingForInvite)
        assertEquals("push-1", state.pushCallId)
    }

    @Test
    fun `invite binds the telnyx id to the push call and fills the caller name`() {
        val state = reduce(push, invite)!!
        assertEquals("local-1", state.localId)
        assertEquals("telnyx-1", state.telnyxCallId)
        assertEquals("Jane Doe", state.remoteName)
        assertEquals(CallPhase.Ringing, state.phase)
    }

    @Test
    fun `answering before the invite arrives keeps the call connecting`() {
        val state = reduce(push, CallEvent.AnswerRequested, invite)!!
        assertEquals(CallPhase.Connecting, state.phase)
        assertEquals("telnyx-1", state.telnyxCallId)
    }

    @Test
    fun `answered call becomes active once and keeps its start time`() {
        val state = reduce(
            push,
            invite,
            CallEvent.AnswerRequested,
            CallEvent.MediaActive(1_000),
            CallEvent.Reconnecting,
            CallEvent.MediaActive(9_000),
        )!!
        assertEquals(CallPhase.Active, state.phase)
        assertEquals(1_000L, state.connectedAtMillis)
        assertEquals(4L, state.elapsedSeconds(5_000))
    }

    @Test
    fun `socket invite without a push starts a ringing call`() {
        val state = reduce(invite.copy(localId = "local-2"))!!
        assertEquals("local-2", state.localId)
        assertEquals(CallDirection.INCOMING, state.direction)
        assertEquals("telnyx-1", state.telnyxCallId)
    }

    @Test
    fun `a second push while in a call does not replace it`() {
        val first = reduce(push, invite)!!
        val after = CallReducer.reduce(first, push.copy(localId = "local-9", pushCallId = "push-9"))
        assertSame(first, after)
    }

    @Test
    fun `outgoing call dials, rings, connects`() {
        val state = reduce(
            CallEvent.OutgoingStarted("local-3", "telnyx-3", "+15555550100"),
            CallEvent.RemoteRinging,
            CallEvent.MediaActive(2_000),
        )!!
        assertEquals(CallDirection.OUTGOING, state.direction)
        assertEquals(CallPhase.Active, state.phase)
    }

    private val outgoing = CallEvent.OutgoingStarted("local-3", "telnyx-3", "+15555550100", nowMillis = 1_000)

    @Test
    fun `outgoing call keeps its start time to ask the server later`() {
        assertEquals(1_000L, reduce(outgoing)!!.startedAtMillis)
    }

    @Test
    fun `an outgoing call that is busy ends with that failure, then the server refines it`() {
        val busy = reduce(outgoing, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 3_000, "telnyx-3", CallFailure.BUSY))!!
        assertEquals(CallFailure.BUSY, busy.failure)
        assertTrue(busy.isEnded)
        val explained = CallReducer.reduce(busy, CallEvent.FailureExplained("local-3", CallFailure.NO_FUNDS))!!
        assertEquals(CallFailure.NO_FUNDS, explained.failure)
    }

    @Test
    fun `the server's answer is ignored for another call, a live call, or an answered call`() {
        val other = reduce(outgoing, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 3_000, failure = CallFailure.BUSY))!!
        assertSame(other, CallReducer.reduce(other, CallEvent.FailureExplained("local-9", CallFailure.NO_FUNDS)))
        val live = reduce(outgoing)!!
        assertSame(live, CallReducer.reduce(live, CallEvent.FailureExplained("local-3", CallFailure.BUSY)))
        val answered = reduce(outgoing, CallEvent.MediaActive(2_000), CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 9_000))!!
        assertNull(answered.failure)
        assertSame(answered, CallReducer.reduce(answered, CallEvent.FailureExplained("local-3", CallFailure.BUSY)))
    }

    @Test
    fun `hanging up yourself is never a failure, and incoming calls carry none`() {
        val cancelled = reduce(outgoing, CallEvent.Ended(EndReason.HUNG_UP_HERE, 2_000, failure = CallFailure.FAILED))!!
        assertNull(cancelled.failure)
        assertSame(cancelled, CallReducer.reduce(cancelled, CallEvent.FailureExplained("local-3", CallFailure.BUSY)))
        val incoming = reduce(push, invite, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 5_000, "telnyx-1", CallFailure.BUSY))!!
        assertNull(incoming.failure)
    }

    @Test
    fun `remote ringing only applies while dialing`() {
        val ringing = reduce(push)!!
        assertSame(ringing, CallReducer.reduce(ringing, CallEvent.RemoteRinging))
    }

    @Test
    fun `caller hanging up before answer is a missed call`() {
        val state = reduce(push, invite, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 5_000, "telnyx-1"))!!
        assertEquals(CallPhase.Ended(EndReason.MISSED), state.phase)
        assertEquals(5_000L, state.endedAtMillis)
    }

    @Test
    fun `missed and answered elsewhere pushes match on the push call id`() {
        val bound = reduce(push, invite)!!
        val missed = CallReducer.reduce(bound, CallEvent.Ended(EndReason.MISSED, 1, "push-1"))!!
        assertEquals(CallPhase.Ended(EndReason.MISSED), missed.phase)
        val elsewhere = CallReducer.reduce(bound, CallEvent.Ended(EndReason.ANSWERED_ELSEWHERE, 1, "PUSH-1"))!!
        assertEquals(CallPhase.Ended(EndReason.ANSWERED_ELSEWHERE), elsewhere.phase)
    }

    @Test
    fun `an end event for another call is ignored`() {
        val bound = reduce(push, invite)!!
        assertSame(bound, CallReducer.reduce(bound, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 1, "someone-else")))
    }

    @Test
    fun `any end event applies while the push call has no telnyx id yet`() {
        val waiting = reduce(push)!!
        val ended = CallReducer.reduce(waiting, CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 1, "socket-id"))!!
        assertEquals(CallPhase.Ended(EndReason.MISSED), ended.phase)
    }

    @Test
    fun `declining is not reported as missed`() {
        val state = reduce(push, CallEvent.Ended(EndReason.DECLINED, 1))!!
        assertEquals(CallPhase.Ended(EndReason.DECLINED), state.phase)
    }

    @Test
    fun `remote hang up after connecting is a normal end`() {
        val state = reduce(push, invite, CallEvent.AnswerRequested, CallEvent.MediaActive(1), CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 61_001))!!
        assertEquals(CallPhase.Ended(EndReason.HUNG_UP_REMOTE), state.phase)
        assertEquals(61L, state.elapsedSeconds(999_999))
    }

    @Test
    fun `the first end reason wins`() {
        val ended = reduce(push, CallEvent.Ended(EndReason.DECLINED, 1), CallEvent.Ended(EndReason.HUNG_UP_REMOTE, 2))!!
        assertEquals(CallPhase.Ended(EndReason.DECLINED), ended.phase)
        assertEquals(1L, ended.endedAtMillis)
    }

    @Test
    fun `nothing changes an ended call except clearing it`() {
        val ended = reduce(push, CallEvent.Ended(EndReason.DECLINED, 1))!!
        listOf(
            CallEvent.AnswerRequested,
            CallEvent.MediaActive(5),
            CallEvent.MuteChanged(true),
            CallEvent.EndpointsChanged(null, emptyList()),
            CallEvent.Reconnecting,
        ).forEach { assertSame(ended, CallReducer.reduce(ended, it)) }
        assertNull(CallReducer.reduce(ended, CallEvent.Cleared))
    }

    @Test
    fun `clearing a live call does nothing`() {
        val live = reduce(push)!!
        assertSame(live, CallReducer.reduce(live, CallEvent.Cleared))
    }

    @Test
    fun `mute and audio routes are tracked`() {
        val speaker = AudioEndpoint("2", "Speaker", AudioRoute.SPEAKER)
        val earpiece = AudioEndpoint("1", "Earpiece", AudioRoute.EARPIECE)
        val state = reduce(
            push,
            CallEvent.MuteChanged(true),
            CallEvent.EndpointsChanged(speaker, listOf(earpiece, speaker)),
        )!!
        assertTrue(state.muted)
        assertEquals(speaker, state.currentEndpoint)
        assertEquals(2, state.availableEndpoints.size)
    }

    @Test
    fun `events with no call are ignored`() {
        listOf(
            CallEvent.AnswerRequested,
            CallEvent.RemoteRinging,
            CallEvent.MediaActive(1),
            CallEvent.Ended(EndReason.MISSED, 1),
            CallEvent.Cleared,
        ).forEach { assertNull(CallReducer.reduce(null, it)) }
    }

    @Test
    fun `a push for a call that came by socket joins it without ringing again`() {
        val socketCall = reduce(invite.copy(localId = "local-socket"))!!
        val joined = reduce(CallEvent.PushJoined("push-9", """{"call_id":"push-9"}"""), start = socketCall)!!
        assertEquals("local-socket", joined.localId)
        assertEquals(CallPhase.Ringing, joined.phase)
        assertEquals("telnyx-1", joined.telnyxCallId)
        assertEquals("push-9", joined.pushCallId)
        // The missed-call push for it now matches by its push id.
        val missed = reduce(CallEvent.Ended(EndReason.MISSED, 5, "push-9"), start = joined)!!
        assertEquals(CallPhase.Ended(EndReason.MISSED), missed.phase)
    }

    @Test
    fun `a joining push never replaces the first push id, and ended calls stay ended`() {
        val pushed = reduce(push, invite)!!
        assertEquals("push-1", reduce(CallEvent.PushJoined("push-2", "{}"), start = pushed)!!.pushCallId)
        val ended = reduce(CallEvent.Ended(EndReason.DECLINED, 2), start = pushed)!!
        assertSame(ended, CallReducer.reduce(ended, CallEvent.PushJoined("push-2", "{}")))
    }

    @Test
    fun `toString leaves out push metadata`() {
        val state = reduce(push.copy(pushMetadata = """{"secret":"routing"}"""))!!
        assertTrue(!state.toString().contains("routing"))
    }
}
