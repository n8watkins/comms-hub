package dev.n8builds.commshub.ui.meetings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.shell.TabChrome

/**
 * The Meetings tab and the call opened from one of its cards. Opening the tab asks the server at once, quietly;
 * nothing of the meetings is kept on the phone.
 */
@Composable
fun MeetingsRoute(graph: AppGraph, chrome: TabChrome, onCallBack: ((String) -> Unit)?) {
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val loader = remember {
        MeetingsLoader(
            scope = scope,
            api = graph.meetingsApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
    LaunchedEffect(loader) { loader.refresh() }
    val listState = rememberLazyListState()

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
