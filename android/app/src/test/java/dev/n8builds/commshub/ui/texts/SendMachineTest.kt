package dev.n8builds.commshub.ui.texts

import dev.n8builds.commshub.data.FakeTextingApi
import dev.n8builds.commshub.data.SendAnswer
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextStatus
import dev.n8builds.commshub.data.TextingFixtures
import dev.n8builds.commshub.data.TextingFixtures.ALEX
import dev.n8builds.commshub.data.TextingFixtures.SENT_ID
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** The send state machine and the outbox: every answer of `POST /api/texts`, and retries with the same key. */
class SendMachineTest {

    private val queued = TextingFixtures.text(SENT_ID, TextDirection.OUTGOING, "Yes, Tuesday at 10 works.")

    private fun refused(status: Int, code: String, message: String? = "Plain sentence.", text: Boolean = false) =
        HubResult.Ok<SendAnswer>(SendAnswer.Refused(status, code, message, if (text) queued.copy(status = TextStatus.FAILED) else null))

    @Test
    fun `a sent or replayed text is done`() {
        assertEquals(SendStep.Done(queued), SendMachine.step(HubResult.Ok(SendAnswer.Sent(queued, replayed = false))))
        assertEquals(SendStep.Done(queued), SendMachine.step(HubResult.Ok(SendAnswer.Sent(queued, replayed = true))))
    }

    @Test
    fun `no answer is not sent, and the retry keeps the key`() {
        assertEquals(SendStep.NotSent(SendFailure.Unknown(offline = true), freshKey = false), SendMachine.step(HubResult.Failed(HubError.NoNetwork)))
        assertEquals(SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false), SendMachine.step(HubResult.Failed(HubError.Unreachable)))
        assertEquals(SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false), SendMachine.step(HubResult.Failed(HubError.RateLimited)))
    }

    @Test
    fun `unconfirmed and in progress keep the key`() {
        val unconfirmed = SendMachine.step(HubResult.Ok(SendAnswer.Refused(502, "send_unconfirmed", "Not known.", queued.copy(status = TextStatus.SENDING))))
        assertEquals(SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false), unconfirmed)
        assertEquals(SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false), SendMachine.step(refused(409, "send_in_progress")))
    }

    @Test
    fun `Telnyx's refusal is the stored failed text`() {
        val step = SendMachine.step(refused(502, "telnyx_refused", text = true)) as SendStep.Done
        assertEquals(TextStatus.FAILED, step.text.status)
        val stop = SendMachine.step(refused(403, "opted_out", text = true)) as SendStep.Done
        assertEquals(TextStatus.FAILED, stop.text.status)
    }

    @Test
    fun `a refusal shows the server's sentence`() {
        listOf("number_blocked", "opted_out", "number_not_allowed", "daily_cap_reached", "number_cap_reached", "text_too_long", "empty_text").forEach { code ->
            assertEquals(SendStep.NotSent(SendFailure.Refused(code, "Plain sentence."), freshKey = false), SendMachine.step(refused(400, code)))
        }
        assertEquals(
            SendStep.NotSent(SendFailure.Refused("texting_not_set_up", "Plain sentence."), freshKey = false),
            SendMachine.step(refused(503, "texting_not_set_up")),
        )
    }

    @Test
    fun `a server error without a sentence is unknown`() {
        assertEquals(SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false), SendMachine.step(refused(500, "http_500", message = null)))
    }

    @Test
    fun `a reused key gets a new one`() {
        val step = SendMachine.step(refused(422, "idempotency_key_reused"))
        assertEquals(SendStep.NotSent(SendFailure.Refused("idempotency_key_reused", "Plain sentence."), freshKey = true), step)
        val text = OutgoingText("l1", ALEX, "Hi", "key-1", "2026-12-13T18:06:00Z")
        assertEquals("key-2", SendMachine.apply(text, step, newKey = { "key-2" }).key)
    }

    @Test
    fun `texting_off and a revoked session are their own steps`() {
        assertEquals(SendStep.TextingOff, SendMachine.step(refused(404, "texting_off")))
        assertEquals(SendStep.SignedOut, SendMachine.step(HubResult.Failed(HubError.SessionRevoked)))
    }

    @Test
    fun `a retry clears the failure and keeps the key`() {
        val failed = OutgoingText("l1", ALEX, "Hi", "key-1", "2026-12-13T18:06:00Z", failure = SendFailure.Unknown(offline = true))
        val again = SendMachine.retry(failed)
        assertNull(again.failure)
        assertTrue(again.sending)
        assertEquals("key-1", again.key)
    }

    // The outbox, end to end over a fake API.

    private val api = FakeTextingApi()
    private var keys = 0
    private var textingOff = 0
    private var revoked = 0

    private fun outbox(scope: kotlinx.coroutines.CoroutineScope) = TextOutbox(
        scope = scope,
        api = api,
        session = { TEST_SESSION },
        onSessionRevoked = { revoked++ },
        onTextingOff = { textingOff++ },
        newKey = { "key-${++keys}" },
        clock = { Instant.parse("2026-12-13T18:06:00Z") },
    )

    @Test
    fun `a text goes out once and shows the server's copy`() = runTest {
        api.send = { _, _, _ -> HubResult.Ok(SendAnswer.Sent(queued, replayed = false)) }
        val box = outbox(this)
        assertTrue(box.send(ALEX, "  Yes, Tuesday at 10 works.  "))
        assertTrue(box.texts.value[ALEX]!!.single().sending)
        advanceUntilIdle()
        val text = box.texts.value[ALEX]!!.single()
        assertEquals(queued, text.sent)
        assertEquals(listOf(Triple(ALEX, "Yes, Tuesday at 10 works.", text.key)), api.sends)
    }

    @Test
    fun `a failed text is retried with the same key`() = runTest {
        api.send = { _, _, _ -> HubResult.Failed(HubError.NoNetwork) }
        val box = outbox(this)
        box.send(ALEX, "Hi")
        advanceUntilIdle()
        val failed = box.texts.value[ALEX]!!.single()
        assertEquals(SendFailure.Unknown(offline = true), failed.failure)
        api.send = { _, _, _ -> HubResult.Ok(SendAnswer.Sent(queued, replayed = true)) }
        box.retry(ALEX, failed.localId)
        assertTrue(box.texts.value[ALEX]!!.single().sending)
        advanceUntilIdle()
        assertEquals(2, api.sends.size)
        assertEquals(api.sends[0].third, api.sends[1].third)
        assertEquals(queued, box.texts.value[ALEX]!!.single().sent)
    }

    @Test
    fun `each text gets its own key`() = runTest {
        api.send = { _, _, _ -> HubResult.Ok(SendAnswer.Sent(queued, replayed = false)) }
        val box = outbox(this)
        box.send(ALEX, "One")
        box.send(ALEX, "Two")
        advanceUntilIdle()
        assertEquals(2, api.sends.map { it.third }.toSet().size)
    }

    @Test
    fun `empty or too long words are not sent`() = runTest {
        val box = outbox(this)
        assertFalse(box.send(ALEX, "   \n "))
        assertFalse(box.send(ALEX, "a".repeat(613)))
        advanceUntilIdle()
        assertTrue(api.sends.isEmpty())
        assertTrue(box.texts.value.isEmpty())
    }

    @Test
    fun `texting_off hides texting, a revoked session signs out`() = runTest {
        api.send = { _, _, _ -> refused(404, "texting_off") }
        val box = outbox(this)
        box.send(ALEX, "Hi")
        advanceUntilIdle()
        assertEquals(1, textingOff)
        api.send = { _, _, _ -> HubResult.Failed(HubError.SessionRevoked) }
        box.send(ALEX, "Hi again")
        advanceUntilIdle()
        assertEquals(1, revoked)
    }

    @Test
    fun `a text the thread shows is forgotten here`() = runTest {
        api.send = { _, _, _ -> HubResult.Ok(SendAnswer.Sent(queued, replayed = false)) }
        val box = outbox(this)
        box.send(ALEX, "Hi")
        advanceUntilIdle()
        box.settled(ALEX, setOf("t_other"))
        assertEquals(1, box.texts.value[ALEX]?.size)
        box.settled(ALEX, setOf(SENT_ID))
        assertNull(box.texts.value[ALEX])
    }

    @Test
    fun `sign-out clears everything`() = runTest {
        val box = outbox(this)
        box.send(ALEX, "Hi")
        advanceUntilIdle()
        box.clear()
        assertTrue(box.texts.value.isEmpty())
    }
}
