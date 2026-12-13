package dev.n8builds.commshub.ui.people

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.data.HistoryItem
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.block.BlockController
import dev.n8builds.commshub.ui.block.BlockError
import dev.n8builds.commshub.ui.contacts.SaveContactButton
import dev.n8builds.commshub.ui.contacts.SaveContactController
import dev.n8builds.commshub.ui.contacts.SaveContactSheet
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.texts.ComposeBox
import dev.n8builds.commshub.ui.texts.PersonBottomBar
import dev.n8builds.commshub.ui.texts.TextRules
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Opens one person's history by number. Null while the server has no person history (a Worker older than it), so every
 * way in (the call screen's header, a contact's number, a Messages avatar, a text in search) hides itself.
 */
val LocalOpenPerson = staticCompositionLocalOf<((String) -> Unit)?> { null }

/**
 * One person's screen: the history thread, Block and Save contact, Call, and while texting is on the message box.
 * A call opened from the thread shows the call screen; Back returns to the thread. The unsent words live in
 * [AppGraph.drafts] (memory only); texts on their way live in [AppGraph.outbox], so leaving the screen does not stop one.
 */
@Composable
fun PersonRoute(graph: AppGraph, number: String, onClose: () -> Unit, onCallBack: ((String) -> Unit)?) {
    val features by graph.features.features.collectAsStateWithLifecycle()
    var openCallId by rememberSaveable(number) { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val controller = remember(number) {
        PersonController(
            scope = scope,
            api = graph.textingApi,
            number = number,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            // A server without the person history: close quietly and hide the ways in.
            onUnavailable = {
                graph.features.historyMissing()
                onClose()
            },
            onRead = graph::onTextsRead,
        )
    }
    LaunchedEffect(controller) { controller.start() }
    val state by controller.state.collectAsStateWithLifecycle()
    val texting = features.texting && state.texting

    // The server's answer is the truth: texts in the feed mean texting is on, none means it was switched off.
    LaunchedEffect(state.person != null, state.texting) {
        if (state.person == null) return@LaunchedEffect
        if (!state.texting && features.texting) graph.features.textingSwitchedOff()
        if (state.texting && !features.texting) graph.features.refresh()
    }
    // Opening the person takes their text notification away; their texts are marked read once loaded.
    LaunchedEffect(number, texting) { if (texting) graph.hubNotifications.cancelText(number) }
    LaunchedEffect(state.items, texting) { if (texting) controller.markRead() }

    val outbox by graph.outbox.texts.collectAsStateWithLifecycle()
    val outgoing = outbox[number].orEmpty()
    LaunchedEffect(state.items) {
        graph.outbox.settled(number, state.items.mapNotNullTo(HashSet()) { (it as? HistoryItem.Text)?.text?.id })
    }
    // No push tells about a status change: while a text of the owner's may still move, the thread is asked again.
    val unsettled = remember(state, outgoing) { PersonFeed.unsettled(state, outgoing) }
    LaunchedEffect(unsettled) {
        if (unsettled.isEmpty()) return@LaunchedEffect
        for (wait in STATUS_POLL_MS) {
            delay(wait)
            controller.refresh()
        }
    }

    BackHandler(enabled = openCallId != null) { openCallId = null }
    BackHandler(enabled = openCallId == null) { onClose() }

    val callId = openCallId
    if (callId != null) {
        // The call screen's own header leads back here.
        CompositionLocalProvider(LocalOpenPerson provides { openCallId = null }) {
            CallDetailRoute(graph = graph, id = callId, onBack = { openCallId = null }, onSeen = {}, onCallBack = onCallBack)
        }
        return
    }

    val person = state.person
    val title = person?.name ?: PhoneNumbers.formatForDisplay(number)
    val startCall = onCallBack ?: LocalStartCall.current
    val listState = rememberLazyListState()

    val blocker = remember(number, person != null) {
        BlockController(
            scope = scope,
            api = graph.blockListApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            initial = if (person?.blocked == true) setOf(number) else emptySet(),
        )
    }
    val blockState by blocker.state.collectAsStateWithLifecycle()
    val blocked = number in blockState.blocked
    val canSave = person != null && person.contact == null && PhoneNumbers.isE164(number)
    var savingContact by rememberSaveable(number) { mutableStateOf(false) }
    val saver = remember(number, canSave) {
        SaveContactController(
            scope = scope,
            api = graph.saveContactApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            number = number,
            initialName = "",
            initialCompany = "",
        )
    }

    val deleter = remember(number) {
        PersonDeleteController(
            scope = scope,
            api = graph.dataStorageApi,
            number = number,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            onDeleted = controller::refresh,
        )
    }
    val deleteState by deleter.state.collectAsStateWithLifecycle()

    var draft by remember(number) { mutableStateOf(graph.drafts.get(number)) }

    PersonScreen(
        number = number,
        state = state,
        outgoing = outgoing,
        texting = texting,
        onBack = onClose,
        onOpenCall = { openCallId = it },
        onLoadOlder = controller::loadOlder,
        onRetry = controller::start,
        onRefresh = controller::refresh,
        onRetrySend = { graph.outbox.retry(number, it.localId) },
        onSendAgain = { graph.outbox.send(number, it.text) },
        listState = listState,
        actions = {
            if (person != null && PhoneNumbers.isE164(number)) {
                BlockButton(number = number, blocked = blocked, busy = number in blockState.busy, onToggle = { blocker.toggle(number) }, pill = true)
            }
            if (canSave) {
                SaveContactButton(onClick = { savingContact = true })
                if (savingContact) {
                    SaveContactSheet(
                        controller = saver,
                        number = number,
                        onDismiss = { savingContact = false },
                        onSaved = {
                            savingContact = false
                            // The server has the contact now: the header shows its name.
                            controller.refresh()
                        },
                    )
                }
            }
            // Only on a server with "delete this person's data" (an older Worker would answer 404).
            if (features.dataControls && person != null && PhoneNumbers.isE164(number)) {
                PersonDeleteButton(busy = deleteState.step == DeleteStep.WORKING, onClick = deleter::start)
                PersonDeleteDialogs(deleteState, who = title, texts = texting, onNext = deleter::next, onDelete = deleter::delete, onCancel = deleter::cancel)
            }
            BlockError(blockState.error)
        },
        bottomBar = {
            PersonBottomBar(
                callButton = { PersonCallButton(number, title, wide = !texting, onCall = startCall) },
                compose = if (texting && person != null) {
                    {
                        ComposeBox(
                            draft = draft,
                            onDraftChange = {
                                draft = it
                                graph.drafts.set(number, it)
                            },
                            onSend = {
                                if (graph.outbox.send(number, draft)) {
                                    draft = ""
                                    graph.drafts.set(number, "")
                                    scope.launch { listState.animateScrollToItem(0) }
                                }
                            },
                            block = TextRules.composeBlock(number, person.optedOut, blocked),
                        )
                    }
                } else {
                    null
                },
            )
        },
    )
}

/** After a text went out: ask again at these waits, so Sent and Delivered show without a pull. */
private val STATUS_POLL_MS = listOf(3_000L, 8_000L, 20_000L, 45_000L)
