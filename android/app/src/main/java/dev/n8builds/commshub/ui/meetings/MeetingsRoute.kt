package dev.n8builds.commshub.ui.meetings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.shell.TabChrome

/**
 * The Meetings tab and the call opened from one of its cards. Showing the tab asks the server at once, quietly; the
 * schedule is kept in memory while the app is open (the main screen owns [loader]) and never on disk.
 */
@Composable
fun MeetingsRoute(graph: AppGraph, chrome: TabChrome, loader: MeetingsLoader, listState: LazyListState, onCallBack: ((String) -> Unit)?) {
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    // The loader and the scroll position belong to the main screen, so the schedule is still there when the tab
    // comes back; it is asked again quietly each time the tab is shown.
    LaunchedEffect(loader) { loader.refresh() }

    // On the schedule itself Back is the tab shell's; only an open call is closed here.
    BackHandler(enabled = openId != null) { openId = null }

    val id = openId
    if (id == null) {
        val state by loader.state.collectAsStateWithLifecycle()
        MeetingsScreen(
            state = state,
            listState = listState,
            chrome = chrome,
            onRefresh = loader::refresh,
            onOpenCall = { openId = it },
            onConfirm = { loader.decide(it.id, Decision.CONFIRM) },
            onDecline = { loader.decide(it.id, Decision.DECLINE) },
        )
    } else {
        CallDetailRoute(graph = graph, id = id, onBack = { openId = null }, onSeen = {}, onCallBack = onCallBack)
    }
}
