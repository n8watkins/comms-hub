package app.commshub.notify

import app.commshub.data.AppSession
import app.commshub.data.AudioStatus
import app.commshub.data.CallDetail
import app.commshub.data.CallItem
import app.commshub.data.CallKind
import app.commshub.data.Meeting
import app.commshub.data.TEST_SESSION
import app.commshub.hub.HubError
import app.commshub.hub.HubResult
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HubPushHandlerTest {

    private val messages = mutableListOf<MessageContent>()
    private val holds = mutableListOf<HoldContent>()
    private var session: AppSession? = TEST_SESSION
    private var allowed = true
    private var revoked = 0
    private var detail: suspend () -> HubResult<CallDetail> = { HubResult.Ok(callDetail()) }
    private var upcoming: suspend () -> HubResult<List<Meeting>> = { HubResult.Ok(emptyList()) }
    private var fetches = 0

    private fun handler() = HubPushHandler(
        session = { session },
        notificationsAllowed = { allowed },
        callDetail = { _, _ -> fetches++; detail() },
        upcoming = { fetches++; upcoming() },
        post = object : HubPushHandler.Poster {
            override fun message(content: MessageContent) {
                messages += content
            }
            override fun hold(content: HoldContent) {
                holds += content
            }
        },
        onSessionRevoked = { revoked++ },
        fetchTimeoutMs = 1_000,
    )

    @Test
    fun `a message is fetched and posted`() = runTest {
        handler().handle(HubPush.Message("call-1", voicemail = false))
        assertEquals(listOf(MessageContent("call-1", false, "Sam Example", "Wants a quote.")), messages)
    }

    @Test
    fun `nothing is fetched while notifications are off`() = runTest {
        allowed = false
        handler().handle(HubPush.Message("call-1", voicemail = false))
        handler().handle(HubPush.MeetingHold("bk_1", null))
        assertEquals(0, fetches)
        assertTrue(messages.isEmpty() && holds.isEmpty())
    }

    @Test
    fun `a slow server gives a generic notification, not none`() = runTest {
        detail = { awaitCancellation() }
        handler().handle(HubPush.Message("call-1", voicemail = true))
        assertEquals(listOf(MessageContent("call-1", true, null, null)), messages)
    }

    @Test
    fun `a signed-out answer posts nothing and signs out`() = runTest {
        detail = { HubResult.Failed(HubError.SessionRevoked) }
        upcoming = { HubResult.Failed(HubError.SessionRevoked) }
        handler().handle(HubPush.Message("call-1", voicemail = false))
        handler().handle(HubPush.MeetingHold("bk_1", null))
        assertTrue(messages.isEmpty() && holds.isEmpty())
        assertEquals(2, revoked)
    }

    @Test
    fun `a hold already decided is not posted`() = runTest {
        handler().handle(HubPush.MeetingHold("bk_1", "call-1"))
        assertTrue(holds.isEmpty())
    }

    private fun callDetail() = CallDetail(
        item = CallItem("call-1", "+15555550100", "Sam Example", CallKind.ASSISTANT, "2026-12-12T17:00:00Z", 60, AudioStatus.READY, null, false, seen = false),
        summary = "Wants a quote.",
        nextStep = null,
        facts = emptyList(),
        voicemailTranscript = null,
        transcript = emptyList(),
    )
}
