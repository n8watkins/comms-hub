package dev.n8builds.commshub.ui.history

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.material3.SnackbarHostState
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.R
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallAudio
import dev.n8builds.commshub.data.LineFilter
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.block.BlockController
import dev.n8builds.commshub.ui.block.BlockError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.contacts.ContactSearchEntry
import dev.n8builds.commshub.ui.contacts.ContactsRoute
import dev.n8builds.commshub.ui.contacts.SaveContactButton
import dev.n8builds.commshub.ui.contacts.SaveContactController
import dev.n8builds.commshub.ui.contacts.SaveContactSheet
import dev.n8builds.commshub.ui.people.LocalOpenPerson
import dev.n8builds.commshub.phone.PhoneNumbers
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay

/**
 * The Calls tab: the plain call log (All and Missed), the "Search contacts" field that opens the contacts list, and one call
 * opened from the log. The loaded pages and the scroll position ([loader], [listState]) are kept by the
 * main screen while the app is open; the open call and the player belong to this composition.
 *
 * [header] is the connection status and the update card above the list. [onCallBack] hands a number
 * to the dial pad; null hides the button.
 */
@Composable
fun CallHistoryRoute(
    graph: AppGraph,
    chrome: TabChrome,
    loader: CallListLoader,
    listState: LazyListState,
    header: @Composable () -> Unit,
    onCallBack: ((String) -> Unit)?,
    /** The line id the list is narrowed to, or null for all lines (the top bar's filter). */
    lineFilter: String? = null,
) {
    var filter by rememberSaveable { mutableStateOf(CallFilter.ALL) }
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var showContacts by rememberSaveable { mutableStateOf(false) }
    // The loader and the scroll position belong to the main screen, so they survive a switch to another tab;
    // showing the tab again refreshes the list quietly.
    LaunchedEffect(loader) { loader.show() }

    // On the list itself Back is the tab shell's; only an open call or the contacts list is closed here.
    BackHandler(enabled = openId != null) { openId = null }
    BackHandler(enabled = openId == null && showContacts) { showContacts = false }

    val id = openId
    if (id == null && showContacts) {
        // The contacts list, reached from the "Search contacts" field; it is no tab of its own.
        ContactsRoute(graph = graph, chrome = chrome, onCallBack = onCallBack, focusSearch = true)
    } else if (id == null) {
        val state by loader.state.collectAsStateWithLifecycle()
        CallListScreen(
            state = state,
            listState = listState,
            chrome = chrome,
            header = {
                header()
                ContactSearchEntry(onClick = { showContacts = true })
                CallFilterChips(filter = filter, onChange = { filter = it })
            },
            show = { filter.matches(it) && LineFilter.matches(it, lineFilter) },
            filteredEmpty = if (lineFilter != null) R.string.filter_empty_line_calls else R.string.filter_empty_missed,
            onRefresh = loader::refresh,
            onLoadMore = loader::loadMore,
            onOpen = { openId = it.id },
        )
    } else {
        CallDetailRoute(graph = graph, id = id, onBack = { openId = null }, onSeen = loader::markSeen, onCallBack = onCallBack)
    }
}

/** One call opened from a list (calls, voicemails or a contact's recent calls); it marks the call seen and offers to block the caller. */
@Composable
internal fun CallDetailRoute(
    graph: AppGraph,
    id: String,
    onBack: () -> Unit,
    onSeen: (String) -> Unit,
    onCallBack: ((String) -> Unit)?,
) {
    val context = LocalContext.current
    val snackbar = remember { SnackbarHostState() }
    val seenFailedText = stringResource(R.string.detail_seen_failed)
    var state by remember(id) { mutableStateOf<DetailState>(DetailState.Loading) }
    var attempt by remember(id) { mutableIntStateOf(0) }
    val call by graph.callController.state.collectAsStateWithLifecycle()
    // A call that rings or is in progress owns the audio: the player is released while one is on, and a new one waits.
    val callActive = call?.let { !it.isEnded } ?: false

    LaunchedEffect(id, attempt) {
        val session = graph.sessionStore.load() ?: return@LaunchedEffect
        state = DetailState.Loading
        when (val result = graph.callHistoryApi.detail(session, id)) {
            is HubResult.Ok -> {
                state = DetailState.Loaded(result.value)
                if (!result.value.item.seen) {
                    // The first opening counts, as in the Hub. The lists show it as read only once the server agreed;
                    // a refusal says so in a snackbar (a signed-out session already sends the owner to sign-in).
                    when (val marked = graph.callHistoryApi.markSeen(session, id)) {
                        is HubResult.Ok -> onSeen(id)
                        is HubResult.Failed -> if (HistoryText.seenFailureShown(marked.error)) {
                            snackbar.showSnackbar(seenFailedText)
                        } else {
                            graph.sessionRevokedByServer()
                        }
                    }
                }
            }
            is HubResult.Failed -> {
                if (result.error == HubError.SessionRevoked) graph.sessionRevokedByServer()
                state = DetailState.Failed(result.error)
            }
        }
    }

    val loaded = (state as? DetailState.Loaded)?.call
    val hasPlayableAudio = loaded?.item?.audio == AudioStatus.READY && !callActive
    val player = if (hasPlayableAudio) {
        val session = graph.sessionStore.load()
        if (session == null) null else {
            val created = remember(id, session.deviceId) {
                CallAudioPlayer(context, CallAudio.url(BuildConfig.HUB_URL, id), CallAudio.headers(session))
            }
            DisposableEffect(created) { onDispose { created.release() } }
            created
        }
    } else {
        null
    }

    // Playback never continues in the background or over a call.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { player?.pause() }
    val playing = player?.state?.collectAsStateWithLifecycle()?.value?.phase == PlaybackPhase.PLAYING
    LaunchedEffect(player, playing) {
        while (playing) {
            delay(POSITION_TICK_MS)
            player.refreshPosition()
        }
    }

    val scope = rememberCoroutineScope()
    // One controller per loaded call: it starts from what the server said about the caller's number.
    val caller = loaded?.item?.from
    val blocker = remember(id, loaded != null) {
        BlockController(
            scope = scope,
            api = graph.blockListApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            initial = if (loaded?.blocked == true && caller != null) setOf(caller) else emptySet(),
        )
    }
    val blockState by blocker.state.collectAsStateWithLifecycle()

    // "Save as contact" only for a caller the server says is in none of the contacts. The sheet starts from what the caller told the receptionist.
    val saveNumber = caller?.takeIf { loaded?.inContacts == false && PhoneNumbers.isE164(it) }
    var savingContact by rememberSaveable(id) { mutableStateOf(false) }
    val saver = remember(id, loaded != null) {
        SaveContactController(
            scope = scope,
            api = graph.saveContactApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
            number = saveNumber.orEmpty(),
            initialName = loaded?.givenName.orEmpty(),
            initialCompany = loaded?.givenOrganization.orEmpty(),
        )
    }
    val openPerson = LocalOpenPerson.current
    val savedText = stringResource(R.string.savecontact_saved, "%s")
    val alreadyText = stringResource(R.string.savecontact_already, "%s")

    CallDetailScreen(
        state = state,
        player = player,
        playbackBlockedByCall = callActive,
        onBack = onBack,
        onRetry = { attempt++ },
        onCallBack = onCallBack,
        snackbarHostState = snackbar,
        extra = {
            if (caller != null) {
                BlockButton(
                    number = caller,
                    blocked = caller in blockState.blocked,
                    busy = caller in blockState.busy,
                    onToggle = { blocker.toggle(caller) },
                    pill = true,
                )
            }
            if (saveNumber != null) {
                SaveContactButton(onClick = { savingContact = true })
                if (savingContact) {
                    SaveContactSheet(
                        controller = saver,
                        number = saveNumber,
                        onDismiss = { savingContact = false },
                        onSaved = { saved ->
                            // The server accepted it: the thread shows the name from now on.
                            savingContact = false
                            loaded?.let { state = DetailState.Loaded(it.copy(inContacts = true, item = it.item.copy(name = saved.name))) }
                            scope.launch { snackbar.showSnackbar((if (saved.created) savedText else alreadyText).replace("%s", saved.name)) }
                        },
                    )
                }
            }
        },
        note = { BlockError(blockState.error) },
        onOpenPerson = openPerson?.let { open ->
            { number: String ->
                player?.pause()
                open(number)
            }
        },
    )
}

private const val POSITION_TICK_MS = 250L
