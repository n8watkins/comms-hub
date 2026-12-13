package dev.n8builds.commshub.ui.blocked

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.AppGraph

/** The block list's controller, kept by Settings so its list line can show the count. Nothing is kept on the phone. */
@Composable
fun rememberBlockedNumbersController(graph: AppGraph): BlockedNumbersController {
    val scope = rememberCoroutineScope()
    return remember {
        BlockedNumbersController(
            scope = scope,
            listApi = graph.blockedNumbersApi,
            blockApi = graph.blockListApi,
            session = { graph.sessionStore.load() },
            onSessionRevoked = graph::sessionRevokedByServer,
        )
    }
}

/** Settings, "Blocked numbers": loads the list from the server when it opens. */
@Composable
fun BlockedNumbersRoute(controller: BlockedNumbersController, onBack: () -> Unit) {
    LaunchedEffect(controller) { controller.load() }
    BackHandler(onBack = onBack)
    val state by controller.state.collectAsStateWithLifecycle()
    BlockedNumbersScreen(state = state, onBack = onBack, onRetry = controller::load, onUnblock = controller::unblock)
}
