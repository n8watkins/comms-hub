package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult

/** Made-up texting values, in the shapes of docs/texting-api.md. Every number is a 555-01xx one. */
object TextingFixtures {
    const val ALEX = "+15555550123"
    const val TEXT_ID = "t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e"
    const val SENT_ID = "t_9a8b7c6d5e4f30211a2b3c4d5e6f7081"

    /** A text id made from [n], so tests can make many distinct ones. */
    fun textId(n: Int): String = "t_" + n.toString(16).padStart(32, '0')

    fun textJson(
        id: String = TEXT_ID,
        direction: String = "incoming",
        number: String = ALEX,
        text: String = "Hi, is Tuesday still good?",
        status: String = "received",
        at: String = "2026-12-13T18:04:11.000Z",
        read: Boolean = false,
        error: String = "null",
        media: String = "null",
    ) = """{"id":"$id","direction":"$direction","number":"$number","text":${quote(text)},"media":$media,"status":"$status","error":$error,""" +
        """"at":"$at","sentAt":null,"deliveredAt":null,"parts":1,"read":$read}"""

    fun text(
        id: String = TEXT_ID,
        direction: TextDirection = TextDirection.INCOMING,
        words: String = "Hi, is Tuesday still good?",
        status: TextStatus = if (direction == TextDirection.INCOMING) TextStatus.RECEIVED else TextStatus.QUEUED,
        at: String = "2026-12-13T18:04:11.000Z",
        read: Boolean = direction == TextDirection.OUTGOING,
        number: String = ALEX,
        error: TextError? = null,
    ) = TextMessage(id, direction, number, words, null, status, error, at, null, null, 1, read)

    fun call(id: String, at: String, kind: CallKind = CallKind.ASSISTANT, summary: String? = "Asked for a quote.") =
        HistoryItem.Call(at, HistoryCall(id, kind, kind == CallKind.OUTGOING, 95, summary))

    fun textItem(text: TextMessage) = HistoryItem.Text(text.at, text)

    fun person(optedOut: Boolean? = false, blocked: Boolean = false, name: String? = "Alex Example") =
        Person(ALEX, name, name?.let { PersonContact(it, "Example Plumbing", false) }, blocked, optedOut)

    fun page(items: List<HistoryItem>, next: String? = null, texting: Boolean = true, person: Person = person()) =
        PersonHistory(person, texting, items, next)

    private fun quote(value: String) = com.google.gson.Gson().toJson(value)
}

/** A [TextingApi] whose answers the test sets; it records what was asked. */
class FakeTextingApi : TextingApi {
    var history: (String?) -> HubResult<PersonHistory> = { HubResult.Failed(HubError.Unreachable) }
    var conversations: (String?) -> HubResult<ConversationPage> = { HubResult.Ok(ConversationPage(emptyList(), null)) }
    var send: (String, String, String) -> HubResult<SendAnswer> = { _, _, _ -> HubResult.Failed(HubError.Unreachable) }
    var markRead: () -> HubResult<Unit> = { HubResult.Ok(Unit) }
    val historyCursors = mutableListOf<String?>()
    val sends = mutableListOf<Triple<String, String, String>>()
    var reads = 0

    override suspend fun history(session: AppSession, number: String, cursor: String?, limit: Int): HubResult<PersonHistory> {
        historyCursors += cursor
        return history(cursor)
    }

    override suspend fun conversations(session: AppSession, cursor: String?, limit: Int) = conversations(cursor)

    override suspend fun conversation(session: AppSession, number: String, cursor: String?, limit: Int): HubResult<ConversationThread> =
        HubResult.Failed(HubError.Unreachable)

    override suspend fun markRead(session: AppSession, number: String): HubResult<Unit> {
        reads++
        return markRead()
    }

    override suspend fun text(session: AppSession, id: String): HubResult<TextMessage> = HubResult.Failed(HubError.Unreachable)

    override suspend fun send(session: AppSession, to: String, text: String, key: String): HubResult<SendAnswer> {
        sends += Triple(to, text, key)
        return send(to, text, key)
    }
}
