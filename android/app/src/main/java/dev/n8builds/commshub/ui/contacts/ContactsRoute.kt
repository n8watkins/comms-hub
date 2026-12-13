package dev.n8builds.commshub.ui.contacts

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.block.BlockController
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.people.LocalOpenPerson
import dev.n8builds.commshub.ui.shell.TabChrome
import kotlinx.coroutines.delay

/**
 * The contacts section, opened from the "Search contacts" field of the Calls tab: the list with search, one contact opened from it, and one of that contact's
 * calls opened from there. Everything it holds belongs to this composition and is dropped when the
 * section closes; contacts are never saved on the phone.
 *
 * [onCallBack] hands a number to the dial pad; null hides the call buttons.
 */
@Composable
fun ContactsRoute(graph: AppGraph, chrome: TabChrome, onCallBack: ((String) -> Unit)?, focusSearch: Boolean = false) {
    var contactId by rememberSaveable { mutableStateOf<String?>(null) }
    var callId by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val loader = remember {
        ContactsLoader(
            scope = scope,
            api = graph.contactsApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
    // The first load is at once; typing waits a moment so each key does not ask the server.
    LaunchedEffect(query) {
        if (loader.state.value.loadedOnce || loader.state.value.loading) delay(SEARCH_DELAY_MS)
        loader.search(query)
    }

    // On the list itself Back is the tab shell's; only an open contact or call is closed here.
    BackHandler(enabled = callId != null || contactId != null) {
        when {
            callId != null -> callId = null
            contactId != null -> contactId = null
            else -> Unit
        }
    }

    val openCall = callId
    val openContact = contactId
    when {
        openCall != null -> CallDetailRoute(graph = graph, id = openCall, onBack = { callId = null }, onSeen = {}, onCallBack = onCallBack)
        openContact != null -> ContactDetailRoute(
            graph = graph,
            id = openContact,
            onBack = { contactId = null },
            onOpenCall = { callId = it },
            onCallBack = onCallBack,
        )
        else -> {
            val state by loader.state.collectAsStateWithLifecycle()
            ContactListScreen(
                // The box shows what is typed now, not the query of the answer on screen.
                state = state.copy(query = query),
                chrome = chrome,
                onQueryChange = { query = it },
                onRefresh = loader::refresh,
                onOpen = { contactId = it.id },
                focusSearch = focusSearch,
            )
        }
    }
}

@Composable
private fun ContactDetailRoute(
    graph: AppGraph,
    id: String,
    onBack: () -> Unit,
    onOpenCall: (String) -> Unit,
    onCallBack: ((String) -> Unit)?,
) {
    var state by remember(id) { mutableStateOf<ContactDetailState>(ContactDetailState.Loading) }
    var attempt by remember(id) { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(id, attempt) {
        val session = graph.sessionStore.load() ?: return@LaunchedEffect
        state = ContactDetailState.Loading
        state = when (val result = graph.contactsApi.detail(session, id)) {
            is HubResult.Ok -> ContactDetailState.Loaded(result.value)
            is HubResult.Failed -> {
                if (result.error == HubError.SessionRevoked) graph.sessionRevokedByServer()
                ContactDetailState.Failed(result.error)
            }
        }
    }

    // One controller per loaded contact: it starts from what the server said about the contact's numbers.
    val loaded = (state as? ContactDetailState.Loaded)?.contact
    val blocker = remember(id, loaded) {
        BlockController(
            scope = scope,
            api = graph.blockListApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            initial = loaded?.blockedNumbers.orEmpty(),
        )
    }
    val blockState by blocker.state.collectAsStateWithLifecycle()

    ContactDetailScreen(
        state = state,
        blockState = blockState,
        onBack = onBack,
        onRetry = { attempt++ },
        onToggleBlock = blocker::toggle,
        onOpenCall = { onOpenCall(it.id) },
        onCallBack = onCallBack,
        onOpenPerson = LocalOpenPerson.current,
    )
}

private const val SEARCH_DELAY_MS = 300L
