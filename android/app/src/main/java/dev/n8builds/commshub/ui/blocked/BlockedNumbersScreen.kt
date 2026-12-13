package dev.n8builds.commshub.ui.blocked

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.BlockedNumber
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.components.ListCardShape
import dev.n8builds.commshub.ui.history.problemText
import java.time.Instant
import java.time.ZoneId

/** The row in Settings that opens the list. */
@Composable
fun BlockedNumbersSettingsRow(onOpen: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .heightIn(min = 64.dp)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Icon(Icons.Outlined.Block, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(24.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(stringResource(R.string.blocked_row_title), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text(stringResource(R.string.blocked_row_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Every blocked number, newest first, with Unblock (after a confirm). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BlockedNumbersScreen(
    state: BlockedNumbersState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onUnblock: (String) -> Unit,
    now: Instant = Instant.now(),
    zone: ZoneId = ZoneId.systemDefault(),
) {
    var confirming by rememberSaveable { mutableStateOf<String?>(null) }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.blocked_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.blocked_back))
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when {
                state.phase == BlockedPhase.LOADING -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                state.phase == BlockedPhase.FAILED -> Message(
                    title = stringResource(R.string.blocked_load_failed, state.error?.let { problemText(it) }.orEmpty()).trim(),
                    body = null,
                    action = stringResource(R.string.blocked_retry),
                    onAction = onRetry,
                )
                state.items.isEmpty() -> Message(
                    title = stringResource(R.string.blocked_empty_title),
                    body = stringResource(R.string.blocked_empty_body),
                    action = null,
                    onAction = {},
                )
                else -> LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (state.error != null) {
                        item(key = "error") {
                            Text(
                                text = stringResource(R.string.block_failed, problemText(state.error)),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.error,
                                modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
                            )
                        }
                    }
                    items(state.items, key = { it.number }) { item ->
                        BlockedRow(item, busy = item.number in state.busy, now = now, zone = zone, onUnblock = { confirming = item.number })
                    }
                }
            }
        }
    }
    confirming?.let { number ->
        AlertDialog(
            onDismissRequest = { confirming = null },
            title = { Text(stringResource(R.string.blocked_confirm_title, PhoneNumbers.formatForDisplay(number))) },
            text = { Text(stringResource(R.string.blocked_confirm_body)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirming = null
                        onUnblock(number)
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                ) { Text(stringResource(R.string.blocked_unblock)) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = null }, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.block_cancel)) }
            },
        )
    }
}

@Composable
private fun Message(title: String, body: String?, action: String?, onAction: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Icons.Outlined.Block, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(40.dp))
        Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)
        if (body != null) {
            Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        }
        if (action != null) TextButton(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp)) { Text(action) }
    }
}

@Composable
private fun BlockedRow(item: BlockedNumber, busy: Boolean, now: Instant, zone: ZoneId, onUnblock: () -> Unit) {
    val blocked = BlockedText.day(item.blockedAt, now, zone)?.let { stringResource(R.string.blocked_since, it) }
    val calls = if (item.calls > 0) pluralStringResource(R.plurals.blocked_calls, item.calls, item.calls) else null
    val last = BlockedText.day(item.lastCallAt, now, zone)?.let { stringResource(R.string.blocked_last_call, it) }
    val facts = listOfNotNull(blocked, calls, last).joinToString(" · ")
    Surface(shape = ListCardShape, color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(PhoneNumbers.formatForDisplay(item.number), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                item.note?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface) }
                if (facts.isNotEmpty()) Text(facts, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = onUnblock, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)) {
                if (busy) CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp) else Text(stringResource(R.string.blocked_unblock))
            }
        }
    }
}
