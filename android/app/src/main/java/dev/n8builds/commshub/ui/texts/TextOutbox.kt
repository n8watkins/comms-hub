package dev.n8builds.commshub.ui.texts

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.SendAnswer
import dev.n8builds.commshub.data.TextMessage
import dev.n8builds.commshub.data.TextingApi
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.UUID

/** Why a text the owner sent is not on its way. */
sealed interface SendFailure {
    /** No answer, or the server could not tell whether Telnyx took it: a retry with the same key sends it at most once. */
    data class Unknown(val offline: Boolean) : SendFailure

    /** The server refused it and sent nothing; [message] is its own sentence. */
    data class Refused(val code: String, val message: String?) : SendFailure
}

/**
 * One text on its way from this phone, before the server has it as a text of its own (then it is [sent]).
 * [key] is its `Idempotency-Key`: made once when the owner pressed Send, sent again on every retry.
 */
data class OutgoingText(
    val localId: String,
    val number: String,
    val words: String,
    val key: String,
    /** When the owner pressed Send, an ISO-8601 instant: the bubble sits there in the thread. */
    val at: String,
    val failure: SendFailure? = null,
    /** The server's text once it answered; the screens show that instead. */
    val sent: TextMessage? = null,
) {
    val sending: Boolean get() = failure == null && sent == null
}

/** What one answer to a send means for the text. */
sealed interface SendStep {
    /** The server has it (sent, or stored as failed by Telnyx's refusal): show [text]. */
    data class Done(val text: TextMessage) : SendStep

    /** Not sent; [failure] says why. A retry uses the same key, or a new one when [freshKey]. */
    data class NotSent(val failure: SendFailure, val freshKey: Boolean) : SendStep

    /** Texting was switched off on the server: hide the texting screens. */
    data object TextingOff : SendStep

    /** The session is gone: the app signs out. */
    data object SignedOut : SendStep
}

/**
 * The send state machine, as pure functions so it is unit tested (docs/texting-api.md, `POST /api/texts`).
 * A text goes Sending -> Done, or Sending -> NotSent -> (tap to retry) Sending with the same key.
 */
object SendMachine {

    fun step(result: HubResult<SendAnswer>): SendStep = when (result) {
        is HubResult.Failed -> when (val error = result.error) {
            HubError.SessionRevoked -> SendStep.SignedOut
            HubError.NoNetwork -> SendStep.NotSent(SendFailure.Unknown(offline = true), freshKey = false)
            is HubError.Refused -> SendStep.NotSent(SendFailure.Refused(error.code, error.message), freshKey = false)
            else -> SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false)
        }
        is HubResult.Ok -> when (val answer = result.value) {
            is SendAnswer.Sent -> SendStep.Done(answer.text)
            is SendAnswer.Refused -> refused(answer)
        }
    }

    private fun refused(answer: SendAnswer.Refused): SendStep = when {
        answer.code == "texting_off" -> SendStep.TextingOff
        // Telnyx refused it (or refused because of STOP): the server stored it as failed. Show that text; sending
        // again is a new text with a new key.
        answer.text != null && answer.code != "send_unconfirmed" -> SendStep.Done(answer.text)
        answer.code == "send_unconfirmed" || answer.code == "send_in_progress" -> SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false)
        // The key was used for other words: a bug on this side. The retry gets a new key.
        answer.code == "idempotency_key_reused" -> SendStep.NotSent(SendFailure.Refused(answer.code, answer.message), freshKey = true)
        answer.status >= 500 && answer.message == null -> SendStep.NotSent(SendFailure.Unknown(offline = false), freshKey = false)
        else -> SendStep.NotSent(SendFailure.Refused(answer.code, answer.message), freshKey = false)
    }

    /** [text] after [step]. */
    fun apply(text: OutgoingText, step: SendStep, newKey: () -> String): OutgoingText = when (step) {
        is SendStep.Done -> text.copy(sent = step.text, failure = null)
        is SendStep.NotSent -> text.copy(failure = step.failure, key = if (step.freshKey) newKey() else text.key)
        SendStep.TextingOff -> text.copy(failure = SendFailure.Refused("texting_off", null))
        SendStep.SignedOut -> text.copy(failure = SendFailure.Unknown(offline = false))
    }

    /** A tap on a text that was not sent: on its way again, with the same key. */
    fun retry(text: OutgoingText): OutgoingText = text.copy(failure = null)
}

/**
 * The texts on their way from this phone, per number, held in memory only (nothing typed is kept on the phone). Sends
 * run in the app's scope, so leaving the screen does not cancel one. [onTextingOff] and [onSessionRevoked] tell the
 * app when an answer means the screens must change.
 */
class TextOutbox(
    private val scope: CoroutineScope,
    private val api: TextingApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val onTextingOff: () -> Unit,
    private val newKey: () -> String = { UUID.randomUUID().toString() },
    private val clock: () -> Instant = Instant::now,
) {
    private val _texts = MutableStateFlow<Map<String, List<OutgoingText>>>(emptyMap())
    val texts: StateFlow<Map<String, List<OutgoingText>>> = _texts.asStateFlow()

    /** Sends [words] to [number]. Returns false (nothing sent) when they are empty or too long. */
    fun send(number: String, words: String): Boolean {
        val clean = SmsParts.clean(words)
        if (clean.isEmpty() || !SmsParts.count(clean).fits) return false
        val text = OutgoingText(localId = newKey(), number = number, words = clean, key = newKey(), at = clock().toString())
        _texts.update { it + (number to (it[number].orEmpty() + text)) }
        post(text)
        return true
    }

    /** A tap on "Not sent. Tap to retry.": the same text with the same key. */
    fun retry(number: String, localId: String) {
        val text = _texts.value[number]?.firstOrNull { it.localId == localId && it.failure != null } ?: return
        val again = SendMachine.retry(text)
        replace(again)
        post(again)
    }

    /** The thread now shows the server's copy of these texts: forget them here. */
    fun settled(number: String, textIds: Set<String>) {
        _texts.update { all ->
            val left = all[number].orEmpty().filterNot { it.sent != null && it.sent.id in textIds }
            if (left.isEmpty()) all - number else all + (number to left)
        }
    }

    /** Signed out: nothing about the account stays in memory. */
    fun clear() {
        _texts.value = emptyMap()
    }

    private fun post(text: OutgoingText) {
        scope.launch {
            val current = session()
            val step = if (current == null) SendStep.SignedOut else SendMachine.step(api.send(current, text.number, text.words, text.key))
            replace(SendMachine.apply(text, step, newKey))
            when (step) {
                SendStep.SignedOut -> onSessionRevoked()
                SendStep.TextingOff -> onTextingOff()
                else -> Unit
            }
        }
    }

    private fun replace(text: OutgoingText) {
        _texts.update { all ->
            val list = all[text.number] ?: return@update all
            all + (text.number to list.map { if (it.localId == text.localId) text else it })
        }
    }
}
