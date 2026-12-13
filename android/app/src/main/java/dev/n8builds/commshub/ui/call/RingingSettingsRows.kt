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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.FilledTonalButton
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.call.RingtoneChoice
import dev.n8builds.commshub.call.TestRingState
import dev.n8builds.commshub.ui.settings.SettingsItem
import dev.n8builds.commshub.ui.theme.LocalCallColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/*
 * The ringing rows of Settings: the ringtone, hiding the background connection's notification, and "Test ring".
 * Each reads and changes the app graph itself, so the Settings screen only places them, one at a time, in its cards.
 */

/** "Ringtone": opens Android's ringtone picker. */
@Composable
fun RingtoneSettingRow() = RingtoneRow()

/** "Hide the connected notification": opens the "Background connection" notification category. */
@Composable
fun HideConnectionSettingRow() {
    val context = LocalContext.current
    val graph = (context.applicationContext as CommsHubApp).graph
    var hidden by remember { mutableStateOf(graph.notifications.connectionNotificationHidden()) }
    LifecycleResumeEffect(Unit) {
        hidden = graph.notifications.connectionNotificationHidden()
        onPauseOrDispose {}
    }
    HideConnectionRow(hidden = hidden, onOpen = { openSettings(context, graph.notifications.connectionChannelSettings()) })
}

/** "Test ring". */
@Composable
fun TestRingSettingRow() = TestRingRow()

/*
 * The same rows drawn from fixed values, with no running app behind them, for the screenshot tests and previews.
 * Nothing they show can be tapped to any effect.
 */

@Composable
fun PreviewRingtoneSettingRow(ringtone: String) = RingtoneRowContent(title = ringtone, onClick = {})

@Composable
fun PreviewHideConnectionSettingRow(connectionHidden: Boolean = false) = HideConnectionRow(hidden = connectionHidden, onOpen = {})

@Composable
fun PreviewTestRingSettingRow(testRing: TestRingState = TestRingState.Idle) =
    TestRingRowContent(state = testRing, busy = false, onStart = {}, onStop = {})

@Composable
private fun HideConnectionRow(hidden: Boolean, onOpen: () -> Unit) {
    SettingsItem(
        title = stringResource(R.string.hide_connection_title),
        value = stringResource(if (hidden) R.string.hide_connection_done else R.string.hide_connection_shown),
        valueColor = if (hidden) LocalCallColors.current.connected else MaterialTheme.colorScheme.primary,
        body = if (hidden) null else stringResource(R.string.hide_connection_body),
        onClick = onOpen,
        onClickLabel = stringResource(R.string.hide_connection_action),
        chevron = true,
    )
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
    RingtoneRowContent(
        title = title ?: stringResource(R.string.ringtone_loading),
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
private fun RingtoneRowContent(title: String, onClick: () -> Unit) {
    SettingsItem(title = stringResource(R.string.ringtone_title), value = title, onClick = onClick, chevron = true)
}

@Composable
private fun TestRingRow() {
    val graph = (LocalContext.current.applicationContext as CommsHubApp).graph
    val state by graph.testRing.state.collectAsStateWithLifecycle()
    var busy by remember { mutableStateOf(false) }
    TestRingRowContent(
        state = state,
        busy = busy,
        onStart = { busy = !graph.testRing.start() },
        onStop = graph.testRing::stop,
    )
}

@Composable
private fun TestRingRowContent(state: TestRingState, busy: Boolean, onStart: () -> Unit, onStop: () -> Unit) {
    val running = state !is TestRingState.Idle
    val value = when (state) {
        is TestRingState.CountingDown -> pluralStringResource(R.plurals.test_ring_countdown, state.secondsLeft, state.secondsLeft)
        TestRingState.Ringing -> stringResource(R.string.test_ring_ringing)
        TestRingState.Idle -> if (busy) stringResource(R.string.test_ring_busy) else null
    }
    SettingsItem(
        title = stringResource(R.string.test_ring_title),
        value = value,
        valueColor = if (running) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
        body = if (running) null else stringResource(R.string.test_ring_body),
    ) {
        if (running) {
            OutlinedButton(onClick = onStop, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.test_ring_stop)) }
        } else {
            FilledTonalButton(onClick = onStart, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.test_ring_action)) }
        }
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
