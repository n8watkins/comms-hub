package dev.n8builds.commshub.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** "Ready for calls", or the plain reason the phone would not ring, with a colored dot. */
@Composable
fun StatusLine(
    status: HomeStatus,
    callerIdNumber: String?,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalCallColors.current
    val (dot, text) = when (status) {
        is HomeStatus.Ready -> colors.connected to (
            callerIdNumber?.let { stringResource(R.string.status_connected, PhoneNumbers.formatForDisplay(it)) }
                ?: stringResource(R.string.status_connected_no_number)
            )
        is HomeStatus.Offline -> colors.offline to stringResource(R.string.status_offline, status.reason)
        is HomeStatus.Blocked -> colors.offline to stringResource(
            when (status.blocker) {
                RingBlocker.NO_PUSH -> R.string.status_no_push
                RingBlocker.NOTIFICATIONS_OFF -> R.string.status_notifications_off
            },
        )
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Dot(dot)
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = text,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (status is HomeStatus.Ready) {
                Text(
                    text = stringResource(
                        when (status.via) {
                            ReadyVia.PUSH -> R.string.status_ready_hint
                            ReadyVia.BACKGROUND_CONNECTION -> R.string.status_ready_hint_background
                            ReadyVia.BACKGROUND_CONNECTION_NO_PUSH -> R.string.status_ready_hint_background_no_push
                        },
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (status is HomeStatus.Offline) {
            TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.status_retry))
            }
        }
    }
}

@Composable
private fun Dot(color: Color) {
    Box(
        modifier = Modifier
            .padding(start = 4.dp)
            .size(10.dp)
            .background(color, CircleShape),
    )
}
