package dev.n8builds.commshub.call

import dev.n8builds.commshub.R
import dev.n8builds.commshub.telnyx.InviteHeaders
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallLinesTest {

    private fun reduce(vararg events: CallEvent, start: CallSession? = null): CallSession? =
        events.fold(start) { state, event -> CallReducer.reduce(state, event) }

    private val push = CallEvent.IncomingPush("local-1", "push-1", "{}", callerName = null, callerNumber = "+15555550123")

    private fun invite(lineId: String?) = CallEvent.IncomingInvite("x", "telnyx-1", "Alex Example", "+15555550123", lineId)

    @Test
    fun `an invite with the line header puts the line on a call that started as a push`() {
        assertEquals("techforpros", reduce(push, invite("techforpros"))!!.lineId)
    }

    @Test
    fun `an invite without the header leaves the line unknown`() {
        assertNull(reduce(push, invite(null))!!.lineId)
    }

    @Test
    fun `a socket call with the header starts with its line`() {
        assertEquals("n8builds", reduce(invite("n8builds"))!!.lineId)
    }

    @Test
    fun `the server's answer fills in a ringing call that has no line yet`() {
        val state = reduce(push, invite(null), CallEvent.LineKnown("local-1", "techforpros"))!!
        assertEquals("techforpros", state.lineId)
    }

    @Test
    fun `the server's answer never replaces the line the invite named`() {
        val state = reduce(push, invite("n8builds"), CallEvent.LineKnown("local-1", "techforpros"))!!
        assertEquals("n8builds", state.lineId)
    }

    @Test
    fun `a late answer for another or an ended call is ignored`() {
        val ringing = reduce(push)!!
        assertNull(reduce(CallEvent.LineKnown("someone-else", "techforpros"), start = ringing)!!.lineId)
        assertNull(reduce(CallEvent.LineKnown("local-1", "techforpros"), start = null))
    }

    @Test
    fun `an outgoing call remembers the line it was placed from`() {
        val state = reduce(CallEvent.OutgoingStarted("local-3", "telnyx-3", "+15555550100", 1_000, lineId = "techforpros"))!!
        assertEquals("techforpros", state.lineId)
        assertNull(reduce(CallEvent.OutgoingStarted("local-3", "telnyx-3", "+15555550100", 1_000))!!.lineId)
    }

    @Test
    fun `the server's unknown line answer is a plain failure with its own words`() {
        assertEquals(CallFailure.UNKNOWN_LINE, CallFailures.fromServer("refused:unknown_line"))
        assertEquals(R.string.call_failure_unknown_line, CallText.failureRes(CallFailure.UNKNOWN_LINE))
        assertEquals(R.string.call_failure_unknown_line_detail, CallText.failureDetailRes(CallFailure.UNKNOWN_LINE))
    }

    @Test
    fun `the invite header is found by name in any case and must be a line id`() {
        assertEquals("techforpros", InviteHeaders.lineId(listOf("X-Hub-Call" to "abc", "X-Hub-Line" to "techforpros")))
        assertEquals("techforpros", InviteHeaders.lineId(listOf("x-hub-line" to " techforpros ")))
        assertNull(InviteHeaders.lineId(listOf("X-Hub-Call" to "abc")))
        assertNull(InviteHeaders.lineId(emptyList()))
        assertNull(InviteHeaders.lineId(listOf("X-Hub-Line" to "Not A Line!")))
        assertNull(InviteHeaders.lineId(listOf("X-Hub-Line" to "")))
    }
}
