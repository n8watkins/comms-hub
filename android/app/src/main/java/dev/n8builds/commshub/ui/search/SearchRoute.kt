package dev.n8builds.commshub.ui.search

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.ui.history.CallDetailRoute
import dev.n8builds.commshub.ui.people.LocalOpenPerson

/**
 * Search across the calls, opened from the field on the Messages tab. The typed text, the results and the open result
 * live in this composition only and are dropped when it closes: nothing is saved on the phone or written to the log.
 * A tap on a result opens the call (the same screen as everywhere else); Back returns to the results.
 *
 * [onCallBack] hands a number to the dial pad; null hides the button. [onSeen] tells the Messages list a call was read.
 */
@Composable
fun SearchRoute(graph: AppGraph, onClose: () -> Unit, onCallBack: ((String) -> Unit)?, onSeen: (String) -> Unit) {
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    // Kept in memory with remember, not saved state: the text never goes into a bundle the system may write out.
    var query by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val loader = remember {
        SearchLoader(
            scope = scope,
            api = graph.searchApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
    val loaded by loader.state.collectAsStateWithLifecycle()
    val features by graph.features.features.collectAsStateWithLifecycle()
    val openPerson = LocalOpenPerson.current
    // A text opens its person, so texts show only while texting is on and the person screen can open.
    val texting = features.texting && openPerson != null
    val state = loaded.copy(hits = SearchVisibility.visible(loaded.hits, texting))

    BackHandler(enabled = openId == null) { onClose() }
    BackHandler(enabled = openId != null) { openId = null }

    val id = openId
    if (id == null) {
        SearchScreen(
            query = query,
            state = state,
            onQueryChange = {
                query = it
                loader.onQueryChange(it)
            },
            onBack = onClose,
            onOpen = { hit ->
                val number = hit.number
                if (hit.kind == SearchKind.TEXT && number != null) openPerson?.invoke(number) else openId = hit.id
            },
            onRetry = loader::retry,
            onLoadMore = loader::loadMore,
            focusField = query.isEmpty(),
        )
    } else {
        CallDetailRoute(graph = graph, id = id, onBack = { openId = null }, onSeen = onSeen, onCallBack = onCallBack)
    }
}
