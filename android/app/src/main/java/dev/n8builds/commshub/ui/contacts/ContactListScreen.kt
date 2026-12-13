package dev.n8builds.commshub.ui.contacts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.ui.components.AvatarLetter
import dev.n8builds.commshub.ui.components.CallIconButton
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.history.problemText
import dev.n8builds.commshub.ui.shell.TabChrome

/** The owner's contacts by name as cards, with a rounded search field and pull to refresh. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactListScreen(
    state: ContactListState,
    chrome: TabChrome,
    onQueryChange: (String) -> Unit,
    onRefresh: () -> Unit,
    onOpen: (ContactItem) -> Unit,
    /** Puts the cursor in the search field at once (the list opened from "Search contacts"). */
    focusSearch: Boolean = false,
) {
    Scaffold(
        topBar = chrome.topBar,
        bottomBar = chrome.bottomBar,
        snackbarHost = chrome.snackbarHost,
        containerColor = MaterialTheme.colorScheme.surface,
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            SearchField(state.query, onQueryChange, focusSearch)
            val mode = ContactListReducer.mode(state)
            // The spinner shows only for a refresh the owner pulled for. Loads the app starts itself
            // (opening a tab, coming back to the app) update the list quietly.
            val busy = state.loading && mode is ContactListMode.Content
            var pulled by remember { mutableStateOf(false) }
            LaunchedEffect(busy) { if (!busy) pulled = false }
            PullToRefreshBox(
                isRefreshing = pulled && busy,
                onRefresh = {
                    pulled = true
                    onRefresh()
                },
                modifier = Modifier.fillMaxSize(),
            ) {
                when (mode) {
                    ContactListMode.Loading -> Centered {
                        CircularProgressIndicator()
                        Text(stringResource(R.string.contacts_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    ContactListMode.Empty -> Centered {
                        Text(stringResource(R.string.contacts_empty_title), style = MaterialTheme.typography.titleMedium)
                        Text(stringResource(R.string.contacts_empty_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    ContactListMode.NoMatch -> Centered {
                        Text(stringResource(R.string.contacts_no_match), style = MaterialTheme.typography.titleMedium)
                    }
                    is ContactListMode.Failed -> Centered {
                        Text(problemText(mode.error), style = MaterialTheme.typography.titleMedium)
                        TextButton(onClick = onRefresh, modifier = Modifier.heightIn(min = 48.dp)) {
                            Text(stringResource(R.string.history_retry))
                        }
                    }
                    ContactListMode.Content -> LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(top = 4.dp, bottom = 8.dp),
                    ) {
                        items(state.contacts, key = { it.id }) { contact ->
                            ContactCard(contact, onClick = { onOpen(contact) })
                        }
                        if (state.total > state.contacts.size) {
                            item(key = "cut") {
                                Text(
                                    stringResource(R.string.contacts_cut, state.contacts.size, state.total),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(16.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** The pill-shaped search field at the top, like the phone's own search bar. */
@Composable
private fun SearchField(query: String, onQueryChange: (String) -> Unit, focus: Boolean) {
    val focusRequester = remember { FocusRequester() }
    if (focus) LaunchedEffect(Unit) { focusRequester.requestFocus() }
    TextField(
        value = query,
        onValueChange = onQueryChange,
        singleLine = true,
        placeholder = { Text(stringResource(R.string.contacts_search), style = MaterialTheme.typography.bodyLarge) },
        leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
        trailingIcon = {
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.contacts_search_clear))
                }
            }
        },
        shape = CircleShape,
        colors = TextFieldDefaults.colors(
            focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent,
            disabledIndicatorColor = Color.Transparent,
        ),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).heightIn(min = 56.dp).focusRequester(focusRequester),
    )
}

@Composable
private fun ContactCard(contact: ContactItem, onClick: () -> Unit) {
    val subtitle = ContactText.subtitle(contact)
    val personal = stringResource(R.string.contacts_personal)
    val description = buildString {
        append(contact.name)
        if (subtitle.isNotEmpty()) append(". ").append(subtitle)
        if (contact.personal) append(". ").append(personal)
    }
    CardRow(
        leading = { Avatar(ContactText.initial(contact)) },
        onClick = onClick,
        trailing = { CallIconButton(number = contact.numbers.firstOrNull(), label = contact.name) },
    ) {
        Column(
            modifier = Modifier.clearAndSetSemantics { contentDescription = description },
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                contact.name,
                fontSize = 20.sp,
                lineHeight = 26.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            // The organization and the number each get a line, so a long company name never splits the number.
            contact.organization?.takeIf { it.isNotBlank() }?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            ContactText.numberLine(contact)?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    softWrap = false,
                )
            }
            if (contact.personal) {
                Text(personal, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

@Composable
internal fun Avatar(letter: String) = AvatarLetter(letter)

@Composable
private fun Centered(content: @Composable () -> Unit) {
    // Scrollable so pull to refresh also works on the empty and error screens.
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        contentPadding = PaddingValues(32.dp),
    ) {
        item { Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) { content() } }
    }
}
