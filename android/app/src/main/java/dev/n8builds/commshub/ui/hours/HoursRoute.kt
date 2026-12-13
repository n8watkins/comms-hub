package dev.n8builds.commshub.ui.hours

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.ui.components.ListCardShape

/** The one controller of the ringing hours, shared by the Calls tab's status line and the Hours part of Settings. */
@Composable
fun rememberHoursController(graph: AppGraph): HoursController {
    val scope = rememberCoroutineScope()
    return remember { HoursController(scope, graph.ringHoursApi, { graph.sessionStore.load() }, graph::sessionRevokedByServer) }
}

/** The Hours part of Settings, asking the server each time it opens. */
@Composable
fun HoursSettingsRows(controller: HoursController) {
    val state by controller.state.collectAsState()
    LaunchedEffect(controller) { controller.refresh() }
    HoursSection(
        state = state,
        onTakeAll = controller::setTakeAll,
        onToggle = controller::setEnabled,
        onOpen = controller::open,
        onAdd = controller::openNew,
        onRetry = controller::refresh,
    )
}

/** The schedule editor, while one is open (see [HoursState.editor]). */
@Composable
fun ScheduleEditorRoute(controller: HoursController) {
    val state by controller.state.collectAsState()
    val editor = state.editor ?: return
    ScheduleEditorScreen(
        editor = editor,
        state = state,
        onChange = controller::edit,
        onCancel = controller::close,
        onSave = controller::save,
        onDelete = controller::delete,
    )
}

/**
 * One line under the connection status while the receptionist is taking calls, in the server's words
 * ("The receptionist is taking calls: outside your hours."). Tapping it opens Settings. Nothing shows while
 * calls ring the owner, or before the server has answered once.
 */
@Composable
fun HoursStatusLine(controller: HoursController, onOpen: () -> Unit) {
    val state by controller.state.collectAsState()
    LaunchedEffect(controller) { controller.refresh() }
    // Coming back to the app is when "outside your hours" may have changed.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { controller.refresh() }
    val server = state.server ?: return
    if (server.ringsNow || server.message.isBlank()) return
    Card(
        onClick = onOpen,
        shape = ListCardShape,
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
            contentColor = MaterialTheme.colorScheme.onSurface,
        ),
        modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(Icons.Outlined.SupportAgent, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(text = server.message, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        }
    }
}
