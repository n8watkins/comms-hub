package dev.n8builds.commshub.call

import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus
import org.junit.Assert.assertEquals
import org.junit.Test

class IncomingPushRoutingTest {

    private val caller = "+15555550123"

    private fun socketCall(number: String? = caller) = CallReducer.reduce(
        null,
        CallEvent.IncomingInvite("local-1", "3f2a0c1e-0000-4000-8000-000000000001", null, number),
    )!!

    private fun pushCall() = CallReducer.reduce(
        null,
        CallEvent.IncomingPush("local-1", "push-1", "{}", null, caller),
    )!!

    private fun match(current: CallSession?, pushCallId: String, number: String? = caller) =
        IncomingPushRouting.match(current, pushCallId, number)

    @Test
    fun `a push with no call rings`() {
        assertEquals(PushMatch.NEW_CALL, match(null, "push-1"))
    }

    @Test
    fun `the same call by socket and by push rings once, matched on the call id`() {
        // Ids are compared without regard to case: the SDK prints UUIDs in lower case.
        assertEquals(PushMatch.SAME_CALL, match(socketCall(), "3F2A0C1E-0000-4000-8000-000000000001", number = null))
    }

    @Test
    fun `the same call rings once when only the caller matches, since Telnyx does not promise equal ids`() {
        assertEquals(PushMatch.SAME_CALL, match(socketCall(), "push-other-id"))
    }

    @Test
    fun `a repeated push for a pushed call rings once`() {
        assertEquals(PushMatch.SAME_CALL, match(pushCall(), "push-1"))
    }

    @Test
    fun `a different caller during a call is turned away`() {
        assertEquals(PushMatch.OTHER_CALL, match(socketCall(), "push-2", number = "+15555550999"))
        assertEquals(PushMatch.OTHER_CALL, match(socketCall(number = null), "push-2", number = null))
    }

    @Test
    fun `a second pushed call from the same number while one rings is turned away`() {
        // The pushed call already has its own push id, so the caller match does not apply.
        assertEquals(PushMatch.OTHER_CALL, match(pushCall(), "push-2"))
    }

    @Test
    fun `a new call while the last one shows Call ended rings`() {
        val ended = CallReducer.reduce(socketCall(), CallEvent.Ended(EndReason.HUNG_UP_HERE, 1))
        assertEquals(PushMatch.NEW_CALL, match(ended, "push-2", number = "+15555550999"))
        // The late push for the call that just ended does not ring again.
        assertEquals(PushMatch.SAME_CALL, match(ended, "3f2a0c1e-0000-4000-8000-000000000001"))
    }

    @Test
    fun `a push on an open socket waits for the invite instead of logging in again`() {
        assertEquals(PushConnect.WAIT_FOR_INVITE, IncomingPushRouting.connectFor(RegistrationStatus.Connected))
        listOf(
            RegistrationStatus.Idle,
            RegistrationStatus.Connecting,
            RegistrationStatus.Offline("Could not reach Telnyx", OfflineKind.SERVER),
        ).forEach { assertEquals(PushConnect.CONNECT_WITH_METADATA, IncomingPushRouting.connectFor(it)) }
    }
}
