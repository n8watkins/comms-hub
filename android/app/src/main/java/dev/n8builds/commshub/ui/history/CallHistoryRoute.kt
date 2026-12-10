package dev.n8builds.commshub.ui.history

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallAudio
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.block.BlockController
import dev.n8builds.commshub.ui.block.BlockError
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.meetings.MeetingsLoader
import dev.n8builds.commshub.ui.meetings.MeetingsScreen
import kotlinx.coroutines.delay

/**
 * The Calls tab: the list, and one call opened from it. The Meetings chip swaps the list for the upcoming meetings. Everything it holds (the loaded pages, the
 * open call, the player) belongs to this composition and is dropped when the tab is left.
 *
 * [header] is the connection status and the update card above the list. [onCallBack] hands a number
 * to the dial pad; null hides the button.
 */
@Composable
fun CallHistoryRoute(
    graph: AppGraph,
    chrome: TabChrome,
    header: @Composable () -> Unit,
    onCallBack: ((String) -> Unit)?,
) {
    var filter by rememberSaveable { mutableStateOf(CallFilter.ALL) }
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val loader = remember {
        CallListLoader(
            scope = scope,
            api = graph.callHistoryApi,
            cache = graph.callListCache,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
    LaunchedEffect(loader) { loader.start() }
    val listState = rememberLazyListState()
    val meetingsLoader = remember {
        MeetingsLoader(
            scope = scope,
            api = graph.meetingsApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
    val meetingsListState = rememberLazyListState()
    // Opening the Meetings chip asks the server at once, quietly; nothing of it is kept on the phone.
    LaunchedEffect(filter) { if (filter == CallFilter.MEETINGS) meetingsLoader.refresh() }

    // On the list itself Back is the tab shell's; only an open call is closed here.
    BackHandler(enabled = openId != null) { openId = null }

    val id = openId
    if (id == null && filter == CallFilter.MEETINGS) {
        val meetings by meetingsLoader.state.collectAsStateWithLifecycle()
        MeetingsScreen(
            state = meetings,
            listState = meetingsListState,
            chrome = chrome,
            header = {
                header()
                CallFilterChips(filter = filter, onChange = { filter = it })
            },
            onRefresh = meetingsLoader::refresh,
            onOpenCall = { openId = it },
        )
    } else if (id == null) {
        val state by loader.state.collectAsStateWithLifecycle()
        CallListScreen(
            state = state,
            listState = listState,
            chrome = chrome,
            header = {
                header()
                CallFilterChips(filter = filter, onChange = { filter = it })
            },
            filter = filter,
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
                    // The first opening counts, as in the Hub; a failure here changes nothing on screen.
                    graph.callHistoryApi.markSeen(session, id)
                    onSeen(id)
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

    CallDetailScreen(
        state = state,
        player = player,
        playbackBlockedByCall = callActive,
        onBack = onBack,
        onRetry = { attempt++ },
        onCallBack = onCallBack,
        extra = {
            if (caller != null) {
                Column(modifier = Modifier.padding(horizontal = 16.dp)) {
                    BlockButton(
                        number = caller,
                        blocked = caller in blockState.blocked,
                        busy = caller in blockState.busy,
                        onToggle = { blocker.toggle(caller) },
                    )
                    BlockError(blockState.error)
                }
            }
        },
    )
}

private const val POSITION_TICK_MS = 250L
