package dev.n8builds.commshub.ui.keypad

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.hub.HubResult

/** A person from the recent calls the keypad offers: tapping fills [number] into the dial pad. */
data class KeypadSuggestion(val name: String, val number: String) {
    /** The short name for the chip: the first word. */
    val label: String get() = name.trim().substringBefore(' ')
}

/** Picks the keypad's suggested contacts from the recent calls. Pure, so it is unit tested. */
object KeypadSuggestions {
    const val MAX = 3

    /**
     * Up to [max] people with a known name, newest call first, one per number. Blocked numbers and possible spam are
     * left out. While digits are typed, only numbers that contain them are offered.
     */
    fun from(calls: List<CallItem>, typed: String, max: Int = MAX): List<KeypadSuggestion> {
        val digits = typed.filter(Char::isDigit)
        val seen = HashSet<String>()
        val out = ArrayList<KeypadSuggestion>(max)
        for (call in calls) {
            val number = call.from ?: continue
            val name = call.name?.trim()?.takeIf { it.isNotEmpty() && it.any(Char::isLetter) } ?: continue
            if (call.kind == CallKind.BLOCKED || call.isSpam) continue
            if (digits.isNotEmpty() && !number.filter(Char::isDigit).contains(digits)) continue
            if (!seen.add(number)) continue
            out += KeypadSuggestion(name, number)
            if (out.size == max) break
        }
        return out
    }
}

/**
 * The recent calls the suggestions come from: the phone's saved copy at once, then the server's first page, quietly.
 * A failure just leaves the suggestions as they were; nothing is shown or stored.
 */
@Composable
fun rememberRecentCalls(graph: AppGraph): List<CallItem> {
    var calls by remember {
        mutableStateOf(graph.sessionStore.load()?.let { graph.callListCache.load(it.deviceId) }.orEmpty())
    }
    LaunchedEffect(Unit) {
        val session = graph.sessionStore.load() ?: return@LaunchedEffect
        val result = graph.callHistoryApi.list(session, cursor = null, limit = 30)
        if (result is HubResult.Ok) calls = result.value.calls
    }
    return calls
}
