package dev.n8builds.commshub.ui.search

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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.CallMade
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.CallMissed
import androidx.compose.material.icons.automirrored.outlined.CallReceived
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.components.AvatarIcon
import dev.n8builds.commshub.ui.components.CardRow
import dev.n8builds.commshub.ui.history.problemText
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * The search screen: a field with the keyboard up, then one card per call that matched. [query] is the text in the field
 * (the caller keeps it in memory only). Stateless, so the screenshot tests can draw it.
 */
@Composable
fun SearchScreen(
    query: String,
    state: SearchState,
    onQueryChange: (String) -> Unit,
    onBack: () -> Unit,
    onOpen: (SearchHit) -> Unit,
    onRetry: () -> Unit,
    onLoadMore: () -> Unit,
    /** Puts the cursor in the field and raises the keyboard when the screen opens. */
    focusField: Boolean = true,
) {
    Scaffold(containerColor = MaterialTheme.colorScheme.surface) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            SearchField(query, onQueryChange, onBack, focusField)
            Box(modifier = Modifier.fillMaxWidth().heightIn(min = 4.dp)) {
                if (state.phase == SearchPhase.SEARCHING) LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            }
            when (state.phase) {
                SearchPhase.TOO_SHORT -> Message(R.string.search_too_short, R.string.search_too_short_body)
                SearchPhase.NO_MATCH -> Message(R.string.search_nothing, R.string.search_nothing_body)
                SearchPhase.FAILED -> Failure(state.error, onRetry)
                SearchPhase.SEARCHING -> if (state.hits.isEmpty()) Message(R.string.search_searching, null) else Results(state, onOpen, onLoadMore)
                SearchPhase.RESULTS -> Results(state, onOpen, onLoadMore)
            }
        }
    }
}

@Composable
private fun SearchField(query: String, onQueryChange: (String) -> Unit, onBack: () -> Unit, focus: Boolean) {
    val requester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    if (focus) {
        LaunchedEffect(Unit) {
            requester.requestFocus()
            keyboard?.show()
        }
    }
    TextField(
        value = query,
        onValueChange = onQueryChange,
        singleLine = true,
        placeholder = { Text(stringResource(R.string.search_field_hint), style = MaterialTheme.typography.bodyLarge) },
        leadingIcon = {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.search_back))
            }
        },
        trailingIcon = {
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.search_clear))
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
        // What is typed here is never kept: no suggestions or learning from the keyboard's own dictionary where the phone honors it.
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Search),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).heightIn(min = 56.dp).focusRequester(requester),
    )
}

@Composable
private fun Message(title: Int, body: Int?) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) {
        Text(stringResource(title), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        if (body != null) {
            Text(
                stringResource(body),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun Failure(error: HubError?, onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) {
        Text(problemText(error ?: HubError.Unreachable), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        TextButton(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
    }
}

@Composable
private fun Results(state: SearchState, onOpen: (SearchHit) -> Unit, onLoadMore: () -> Unit) {
    val now = remember { Instant.now() }
    val zone = remember { ZoneId.systemDefault() }
    val locale = LocalConfiguration.current.locales[0]
    LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 4.dp, bottom = 16.dp)) {
        items(state.hits, key = { it.id }) { hit -> ResultCard(hit, now, zone, locale, onClick = { onOpen(hit) }) }
        if (state.nextCursor != null || state.loadingMore || state.moreFailed) {
            item(key = "more") {
                Box(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp), contentAlignment = Alignment.Center) {
                    when {
                        state.loadingMore -> CircularProgressIndicator(modifier = Modifier.size(24.dp))
                        state.moreFailed -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(stringResource(R.string.search_more_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = onLoadMore, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_retry)) }
                        }
                        else -> TextButton(onClick = onLoadMore, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.history_load_more)) }
                    }
                }
            }
        }
    }
}

/** One result: the type icon, who, the type and when, and the snippet with the match in bold. */
@Composable
fun ResultCard(hit: SearchHit, now: Instant, zone: ZoneId, locale: Locale, onClick: () -> Unit) {
    val who = hit.who.ifBlank { stringResource(R.string.unknown_caller) }
    val kind = stringResource(kindLabel(hit.kind))
    val whenText = SearchText.whenLabel(hit.startedAt, now, zone, locale, stringResource(R.string.history_today), stringResource(R.string.history_yesterday))
    val line = listOfNotNull(kind, whenText).joinToString(" · ")
    val description = "$who. $line. ${hit.snippet.text}"
    CardRow(
        leading = {
            AvatarIcon(kindIcon(hit.kind), tinted = hit.kind == SearchKind.RECEPTIONIST || hit.kind == SearchKind.VOICEMAIL || hit.kind == SearchKind.TEXT)
        },
        onClick = onClick,
    ) {
        Column(modifier = Modifier.clearAndSetSemantics { contentDescription = description }, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                who,
                fontSize = 20.sp,
                lineHeight = 26.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                line,
                style = MaterialTheme.typography.bodyMedium,
                color = if (hit.kind == SearchKind.MISSED) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                highlighted(hit.snippet, MaterialTheme.colorScheme.onSurface),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** The snippet as text with the matched range in bold, in the strong text color. */
internal fun highlighted(snippet: SearchSnippet, strong: Color): AnnotatedString {
    val parts = SnippetText.parts(snippet)
    return buildAnnotatedString {
        append(parts.before)
        withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = strong)) { append(parts.match) }
        append(parts.after)
    }
}

private fun kindLabel(kind: SearchKind): Int = when (kind) {
    SearchKind.RECEPTIONIST -> R.string.search_kind_receptionist
    SearchKind.VOICEMAIL -> R.string.search_kind_voicemail
    SearchKind.ANSWERED -> R.string.search_kind_answered
    SearchKind.MISSED -> R.string.search_kind_missed
    SearchKind.OUTGOING -> R.string.search_kind_outgoing
    SearchKind.BLOCKED -> R.string.search_kind_blocked
    SearchKind.OTHER -> R.string.search_kind_other
    SearchKind.TEXT -> R.string.search_kind_text
}

private fun kindIcon(kind: SearchKind) = when (kind) {
    SearchKind.RECEPTIONIST -> Icons.Outlined.SupportAgent
    SearchKind.VOICEMAIL -> Icons.Outlined.Voicemail
    SearchKind.ANSWERED, SearchKind.OTHER -> Icons.AutoMirrored.Outlined.CallReceived
    SearchKind.MISSED -> Icons.AutoMirrored.Outlined.CallMissed
    SearchKind.OUTGOING -> Icons.AutoMirrored.Outlined.CallMade
    SearchKind.BLOCKED -> Icons.Outlined.Block
    SearchKind.TEXT -> Icons.AutoMirrored.Outlined.Chat
}
