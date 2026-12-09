package dev.n8builds.commshub.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import dev.n8builds.commshub.telnyx.RegistrationStatus
import dev.n8builds.commshub.ui.theme.LocalCallColors

/** "Connected", "Connecting" or "Offline and why", with a colored dot. */
@Composable
fun StatusLine(
    status: RegistrationStatus,
    callerIdNumber: String?,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalCallColors.current
    val (dot, text) = when (status) {
        RegistrationStatus.Connected -> colors.connected to (
            callerIdNumber?.let { stringResource(R.string.status_connected, PhoneNumbers.formatForDisplay(it)) }
                ?: stringResource(R.string.status_connected_no_number)
            )
        RegistrationStatus.Connecting -> colors.connecting to stringResource(R.string.status_connecting)
        is RegistrationStatus.Offline -> colors.offline to stringResource(R.string.status_offline, status.reason)
        RegistrationStatus.Idle -> MaterialTheme.colorScheme.outline to stringResource(R.string.status_idle)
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
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (status is RegistrationStatus.Offline || status == RegistrationStatus.Idle) {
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
