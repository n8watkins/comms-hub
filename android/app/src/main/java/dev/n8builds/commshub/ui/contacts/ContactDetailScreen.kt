package dev.n8builds.commshub.ui.contacts

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.outlined.History
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.ContactCall
import dev.n8builds.commshub.data.ContactDetail
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.block.BlockButton
import dev.n8builds.commshub.ui.block.BlockError
import dev.n8builds.commshub.ui.block.BlockState
import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.history.outcomeLabel
import dev.n8builds.commshub.ui.history.problemText
import java.time.Instant
import java.time.ZoneId

/** The detail screen's own state while the contact is fetched. */
sealed interface ContactDetailState {
    data object Loading : ContactDetailState
    data class Loaded(val contact: ContactDetail) : ContactDetailState
    data class Failed(val error: HubError) : ContactDetailState
}

/** One contact: the numbers (call, block or unblock each) and the latest calls from them. Texts are shown as plain text. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactDetailScreen(
    state: ContactDetailState,
    blockState: BlockState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onToggleBlock: (String) -> Unit,
    onOpenCall: (ContactCall) -> Unit,
    onCallBack: ((String) -> Unit)?,
    /** Opens a number's person history; null while the server has none. */
    onOpenPerson: ((String) -> Unit)? = null,
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.contact_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        when (state) {
            ContactDetailState.Loading -> Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator()
                    Text(stringResource(R.string.contact_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            is ContactDetailState.Failed -> Box(Modifier.fillMaxSize().padding(padding).padding(32.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(problemText(state.error), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
                }
            }
            is ContactDetailState.Loaded -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .navigationBarsPadding()
                    .padding(bottom = 24.dp),
            ) {
                Body(state.contact, blockState, onToggleBlock, onOpenCall, onCallBack, onOpenPerson)
            }
        }
    }
}

@Composable
private fun Body(
    contact: ContactDetail,
    blockState: BlockState,
    onToggleBlock: (String) -> Unit,
    onOpenCall: (ContactCall) -> Unit,
    onCallBack: ((String) -> Unit)?,
    onOpenPerson: ((String) -> Unit)?,
) {
    val item = contact.item
    Row(
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Avatar(ContactText.initial(item))
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(item.name, style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurface)
            item.organization?.let {
                Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (item.personal) {
                Text(stringResource(R.string.contacts_personal), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }

    Header(stringResource(R.string.contact_numbers))
    item.numbers.forEach { number ->
        val blocked = number in blockState.blocked
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(PhoneNumbers.formatForDisplay(number), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                if (blocked) {
                    Text(stringResource(R.string.contact_blocked), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
                }
            }
            if (onOpenPerson != null) {
                // Everything with this number: its calls and, while texting is on, its texts.
                IconButton(onClick = { onOpenPerson(number) }, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Outlined.History, contentDescription = stringResource(R.string.person_open_history, PhoneNumbers.formatForDisplay(number)))
                }
            }
            if (onCallBack != null) {
                IconButton(onClick = { onCallBack(number) }, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Filled.Call, contentDescription = stringResource(R.string.contact_call, PhoneNumbers.formatForDisplay(number)))
                }
            }
            BlockButton(number = number, blocked = blocked, busy = number in blockState.busy, onToggle = { onToggleBlock(number) })
        }
    }
    Column(modifier = Modifier.padding(horizontal = 16.dp)) { BlockError(blockState.error) }

    if (contact.recentCalls.isNotEmpty()) {
        Header(stringResource(R.string.contact_recent_calls))
        val now = remember { Instant.now() }
        val zone = remember { ZoneId.systemDefault() }
        val locale = LocalConfiguration.current.locales[0]
        contact.recentCalls.forEach { call ->
            val whenText = HistoryText.whenText(call.startedAt, now, zone, locale)?.let { w ->
                if (w.day == DayKind.YESTERDAY) stringResource(R.string.history_yesterday) else w.label
            }.orEmpty()
            val length = HistoryText.duration(call.durationSecs)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onOpenCall(call) }
                    .heightIn(min = 56.dp)
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(outcomeLabel(HistoryText.outcome(call.kind)), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                    if (length != null) {
                        Text(stringResource(R.string.detail_length, length), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Text(whenText, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

@Composable
private fun Header(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
    )
}
