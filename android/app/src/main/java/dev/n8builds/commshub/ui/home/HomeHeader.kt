package dev.n8builds.commshub.ui.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.ui.components.ListCardShape

/**
 * What sits above the calls: the connection status, anything that still needs the owner's OK, and the
 * update card (empty in store builds and when there is no update).
 */
@Composable
fun CallsHeader(
    status: HomeStatus,
    callerIdNumber: String?,
    setupItemsMissing: Int,
    onRetry: () -> Unit,
    onOpenSetup: () -> Unit,
    updateRow: @Composable () -> Unit = {},
    /** One line while the receptionist is taking calls (empty otherwise); see ui/hours. */
    hoursRow: @Composable () -> Unit = {},
) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
        Surface(shape = ListCardShape, color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
            StatusLine(
                status = status,
                callerIdNumber = callerIdNumber,
                onRetry = onRetry,
                modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp),
            )
        }
        hoursRow()
        if (setupItemsMissing > 0) {
            SetupNeededCard(count = setupItemsMissing, onOpen = onOpenSetup)
        }
        updateRow()
    }
}

@Composable
private fun SetupNeededCard(count: Int, onOpen: () -> Unit) {
    Card(
        onClick = onOpen,
        shape = ListCardShape,
        // Calm surface with an error-colored icon and button: the warning is clear without a block of red.
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            contentColor = MaterialTheme.colorScheme.onSurface,
        ),
        modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    ) {
        Row(
            modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = MaterialTheme.colorScheme.error)
            Text(
                text = pluralStringResource(R.plurals.home_setup_needed, count, count),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(
                onClick = onOpen,
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.home_setup_fix))
            }
        }
    }
}

@Composable
fun rememberSnackbarHostState(): SnackbarHostState = remember { SnackbarHostState() }
