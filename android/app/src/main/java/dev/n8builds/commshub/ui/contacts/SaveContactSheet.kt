package dev.n8builds.commshub.ui.contacts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.SavedContact
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.history.ActionPillHeight
import dev.n8builds.commshub.ui.history.ActionPillPadding
import dev.n8builds.commshub.ui.history.problemText

/** "Save as contact", beside Call back and Block on a call from a number that is in none of the owner's contacts. */
@Composable
fun SaveContactButton(onClick: () -> Unit) {
    val description = stringResource(R.string.savecontact_title)
    OutlinedButton(
        onClick = onClick,
        contentPadding = ActionPillPadding,
        modifier = Modifier.heightIn(min = ActionPillHeight).semantics { contentDescription = description },
    ) {
        Icon(Icons.Outlined.PersonAdd, contentDescription = null, modifier = Modifier.size(18.dp))
        Text(stringResource(R.string.savecontact_action), modifier = Modifier.padding(start = 8.dp), maxLines = 1)
    }
}

/** The sheet over the call. It closes through [onDismiss] (Cancel, a swipe) or [onSaved] (the server accepted the contact). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SaveContactSheet(controller: SaveContactController, number: String, onDismiss: () -> Unit, onSaved: (SavedContact) -> Unit) {
    val state by controller.state.collectAsStateWithLifecycle()
    state.saved?.let { saved -> androidx.compose.runtime.LaunchedEffect(saved) { onSaved(saved) } }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        SaveContactContent(
            number = number,
            state = state,
            onName = controller::setName,
            onCompany = controller::setCompany,
            onSave = controller::save,
            onCancel = onDismiss,
        )
    }
}

/** What is inside the sheet; separate so a screenshot test can draw it without a window. */
@Composable
fun SaveContactContent(
    number: String,
    state: SaveContactState,
    onName: (String) -> Unit,
    onCompany: (String) -> Unit,
    onSave: () -> Unit,
    onCancel: () -> Unit,
) {
    val problem = SaveContactForm.problem(state.name, state.company)
    // A hint only once there is something to correct: an untouched empty name is not scolded.
    val nameHint = when (problem) {
        FormProblem.NAME_REQUIRED -> if (state.name.isNotEmpty()) R.string.savecontact_name_required else null
        FormProblem.NAME_TOO_LONG -> R.string.savecontact_too_long
        else -> null
    }
    Column(
        modifier = Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 24.dp).padding(bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(R.string.savecontact_title), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(stringResource(R.string.savecontact_number), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(PhoneNumbers.formatForDisplay(number), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
        }
        OutlinedTextField(
            value = state.name,
            onValueChange = onName,
            label = { Text(stringResource(R.string.savecontact_name)) },
            singleLine = true,
            enabled = !state.busy,
            isError = nameHint != null,
            supportingText = nameHint?.let { { Text(stringResource(it)) } },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = state.company,
            onValueChange = onCompany,
            label = { Text(stringResource(R.string.savecontact_company)) },
            singleLine = true,
            enabled = !state.busy,
            isError = problem == FormProblem.COMPANY_TOO_LONG,
            supportingText = if (problem == FormProblem.COMPANY_TOO_LONG) { { Text(stringResource(R.string.savecontact_too_long)) } } else null,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            modifier = Modifier.fillMaxWidth(),
        )
        state.error?.let { SaveFailure(it) }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onCancel, enabled = !state.busy, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.savecontact_cancel)) }
            Button(onClick = onSave, enabled = problem == null && !state.busy, modifier = Modifier.heightIn(min = 48.dp)) {
                if (state.busy) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                } else {
                    Text(stringResource(R.string.savecontact_save))
                }
            }
        }
    }
}

@Composable
private fun SaveFailure(error: HubError) {
    val reason = when (SaveContactText.problem(error)) {
        SaveProblem.NEEDS_WRITE -> stringResource(R.string.savecontact_needs_write)
        SaveProblem.NOT_CONNECTED -> stringResource(R.string.savecontact_not_connected)
        SaveProblem.GOOGLE_REFUSED -> stringResource(R.string.savecontact_google_refused)
        SaveProblem.OFFLINE, SaveProblem.UNREACHABLE -> problemText(error)
        SaveProblem.OTHER -> stringResource(R.string.savecontact_other)
    }
    Text(
        text = stringResource(R.string.savecontact_failed, reason),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
    )
}
