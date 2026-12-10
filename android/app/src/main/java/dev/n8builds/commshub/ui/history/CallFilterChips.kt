package dev.n8builds.commshub.ui.history

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.n8builds.commshub.R

/** All, Missed, Voicemail and Meetings chips above the calls. */
@Composable
fun CallFilterChips(filter: CallFilter, onChange: (CallFilter) -> Unit) {
    Row(
        modifier = Modifier
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        CallFilter.entries.forEach { option ->
            FilterChip(
                selected = option == filter,
                onClick = { onChange(option) },
                label = {
                    Text(
                        stringResource(
                            when (option) {
                                CallFilter.ALL -> R.string.filter_all
                                CallFilter.MISSED -> R.string.filter_missed
                                CallFilter.VOICEMAIL -> R.string.filter_voicemail
                                CallFilter.MEETINGS -> R.string.filter_meetings
                            },
                        ),
                        style = MaterialTheme.typography.labelLarge,
                    )
                },
                modifier = Modifier.heightIn(min = 40.dp),
            )
        }
    }
}
