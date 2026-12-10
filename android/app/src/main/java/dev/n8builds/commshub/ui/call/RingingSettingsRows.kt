package dev.n8builds.commshub.ui.call

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.RingtoneManager
import android.net.Uri
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.MusicNote
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.outlined.RingVolume
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.call.RingtoneChoice
import dev.n8builds.commshub.call.TestRingState
import dev.n8builds.commshub.ui.theme.LocalCallColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The ringing rows of Settings: the ringtone, hiding the background connection's notification, and
 * "Test ring". They read and change the app graph themselves, so the Settings screen only places them.
 */
@Composable
fun RingingSettingsRows() {
    val context = LocalContext.current
    val graph = (context.applicationContext as CommsHubApp).graph

    RingtoneRow()

    var hidden by remember { mutableStateOf(graph.notifications.connectionNotificationHidden()) }
    LifecycleResumeEffect(Unit) {
        hidden = graph.notifications.connectionNotificationHidden()
        onPauseOrDispose {}
    }
    SettingsActionRow(
        icon = Icons.Outlined.NotificationsOff,
        title = stringResource(R.string.hide_connection_title),
        body = stringResource(R.string.hide_connection_body),
    ) {
        if (hidden) {
            DoneLine(stringResource(R.string.hide_connection_done))
        } else {
            FilledTonalButton(
                onClick = { openSettings(context, graph.notifications.connectionChannelSettings()) },
                modifier = Modifier.heightIn(min = 48.dp),
            ) { Text(stringResource(R.string.hide_connection_action)) }
        }
    }

    TestRingRow()
}

@Composable
private fun RingtoneRow() {
    val context = LocalContext.current
    val ringtones = (context.applicationContext as CommsHubApp).graph.ringtones
    var version by remember { mutableIntStateOf(0) }
    var title by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(version) {
        title = withContext(Dispatchers.IO) { ringtones.title() }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            ringtones.choose(data?.let { IntentCompat.getParcelableExtra(it, RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri::class.java) })
            version++
        }
    }
    val pickerTitle = stringResource(R.string.ringtone_picker_title)
    SettingsActionRow(
        icon = Icons.Outlined.MusicNote,
        title = stringResource(R.string.ringtone_title),
        body = title ?: stringResource(R.string.ringtone_loading),
        onClick = {
            val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_RINGTONE)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, pickerTitle)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, RingtoneChoice.DEFAULT)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, ringtones.pickerSelection())
            try {
                picker.launch(intent)
            } catch (e: ActivityNotFoundException) {
                Log.w(TAG, "No ringtone picker on this phone", e)
            }
        },
    )
}

@Composable
private fun TestRingRow() {
    val graph = (LocalContext.current.applicationContext as CommsHubApp).graph
    val state by graph.testRing.state.collectAsStateWithLifecycle()
    var busy by remember { mutableStateOf(false) }
    SettingsActionRow(
        icon = Icons.Outlined.RingVolume,
        title = stringResource(R.string.test_ring_title),
        body = stringResource(R.string.test_ring_body),
    ) {
        when (val current = state) {
            TestRingState.Idle -> {
                if (busy) {
                    Text(
                        stringResource(R.string.test_ring_busy),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                FilledTonalButton(
                    onClick = { busy = !graph.testRing.start() },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.test_ring_action)) }
            }
            is TestRingState.CountingDown, TestRingState.Ringing -> {
                Text(
                    text = if (current is TestRingState.CountingDown) {
                        pluralStringResource(R.plurals.test_ring_countdown, current.secondsLeft, current.secondsLeft)
                    } else {
                        stringResource(R.string.test_ring_ringing)
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
                OutlinedButton(
                    onClick = graph.testRing::stop,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.test_ring_stop)) }
            }
        }
    }
}

/** One Settings row: icon, title, a line of text, and optional controls under it. The whole row is the target when [onClick] is set. */
@Composable
private fun SettingsActionRow(
    icon: ImageVector,
    title: String,
    body: String,
    onClick: (() -> Unit)? = null,
    controls: @Composable ColumnScope.() -> Unit = {},
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 2.dp).size(24.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            controls()
        }
    }
}

@Composable
private fun DoneLine(text: String) {
    val colors = LocalCallColors.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.heightIn(min = 32.dp),
    ) {
        Icon(Icons.Outlined.CheckCircle, contentDescription = null, tint = colors.connected, modifier = Modifier.size(18.dp))
        Text(text, style = MaterialTheme.typography.labelLarge, color = colors.connected)
    }
}

private fun openSettings(context: Context, intent: Intent) {
    try {
        context.startActivity(intent)
    } catch (e: ActivityNotFoundException) {
        Log.w(TAG, "Settings screen not available", e)
    }
}

private const val TAG = "RingingSettingsRows"
