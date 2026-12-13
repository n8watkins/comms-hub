package dev.n8builds.commshub.ui.people

import dev.n8builds.commshub.data.HistoryItem
import dev.n8builds.commshub.data.Person
import dev.n8builds.commshub.data.PersonHistory
import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextStatus
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.history.HistoryText
import dev.n8builds.commshub.ui.texts.OutgoingText
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** What the person screen is loading. */
enum class FeedLoad { INITIAL, IDLE, REFRESHING, OLDER }

/** One person's history as the screen holds it: [items] newest first, as the server sends them. */
data class PersonState(
    val person: Person? = null,
    /** Whether the server put texts in this feed (texting on). */
    val texting: Boolean = false,
    val items: List<HistoryItem> = emptyList(),
    val nextCursor: String? = null,
    val load: FeedLoad = FeedLoad.INITIAL,
    /** Why the first page did not load; null once it did. */
    val error: HubError? = null,
    /** Loading an older page failed; scrolling up again or the retry row asks again. */
    val olderFailed: Boolean = false,
)

/** One row of the thread, newest first (the screen draws it bottom up, like a chat). */
sealed interface FeedEntry {
    val key: String

    data class Item(val item: HistoryItem) : FeedEntry {
        override val key: String get() = item.key
    }

    /** A text still on its way from this phone (or not sent). */
    data class Outgoing(val text: OutgoingText) : FeedEntry {
        override val key: String get() = "out:${text.localId}"
    }

    /** The day heading above the entries of [date] (it follows them in this newest-first list). */
    data class Day(val date: LocalDate, val kind: DayKind) : FeedEntry {
        override val key: String get() = "day:$date"
    }
}

/** The person history's paging and merging, as pure functions so they are unit tested. */
object PersonFeed {

    /** The first page, or a refresh when nothing was loaded yet. */
    fun first(page: PersonHistory): PersonState = PersonState(
        person = page.person,
        texting = page.texting,
        items = dedupe(page.items),
        nextCursor = page.nextCursor,
        load = FeedLoad.IDLE,
    )

    /**
     * A fresh first page over what is loaded. When the page reaches into the loaded items (its oldest item is one of
     * them), the older items and the cursor stay, so the owner keeps his place; otherwise more is new than a page holds,
     * and the feed starts again from this page.
     */
    fun newest(state: PersonState, page: PersonHistory): PersonState {
        if (state.items.isEmpty()) return first(page)
        val oldest = page.items.lastOrNull() ?: return first(page)
        val at = state.items.indexOfFirst { it.key == oldest.key }
        if (page.nextCursor == null || at < 0) return first(page)
        return state.copy(
            person = page.person,
            texting = page.texting,
            items = dedupe(page.items + state.items.drop(at + 1)),
            load = FeedLoad.IDLE,
            error = null,
        )
    }

    /** An older page, added after (above, on screen) what is loaded. */
    fun older(state: PersonState, page: PersonHistory): PersonState = state.copy(
        items = dedupe(state.items + page.items),
        nextCursor = page.nextCursor,
        load = FeedLoad.IDLE,
        olderFailed = false,
    )

    fun canLoadOlder(state: PersonState): Boolean =
        state.nextCursor != null && state.load == FeedLoad.IDLE && state.error == null

    /** The first occurrence of each item wins: a page boundary that moved never shows an item twice. */
    fun dedupe(items: List<HistoryItem>): List<HistoryItem> {
        val seen = HashSet<String>()
        return items.filter { seen.add(it.key) }
    }

    /**
     * The thread as the screen draws it: texts on their way from this phone first (newest), then the server's items,
     * with a day heading after each day's last (oldest) entry. A text the server already has is shown once, as the
     * server's. While older pages remain, the oldest day gets no heading yet: more of that day may still come.
     */
    fun entries(state: PersonState, outgoing: List<OutgoingText>, now: Instant, zone: ZoneId): List<FeedEntry> {
        val shownIds = state.items.mapNotNullTo(HashSet()) { (it as? HistoryItem.Text)?.text?.id }
        val local = outgoing
            .filter { it.sent == null || it.sent.id !in shownIds }
            .sortedByDescending { it.at }
            .map { FeedEntry.Outgoing(it) }
        val all: List<Pair<FeedEntry, String>> =
            local.map { it to it.text.at } + state.items.map { FeedEntry.Item(it) to it.at }
        val out = ArrayList<FeedEntry>(all.size + 8)
        all.forEachIndexed { index, (entry, at) ->
            out += entry
            val day = HistoryText.dayOf(at, now, zone) ?: return@forEachIndexed
            val next = all.getOrNull(index + 1)?.second?.let { HistoryText.dayOf(it, now, zone) }
            val lastOfDay = if (next == null) state.nextCursor == null else next.date != day.date
            if (lastOfDay) out += FeedEntry.Day(day.date, day.kind)
        }
        return out
    }

    /** Ids of outgoing texts whose status may still change (sending, queued, sent): the screen asks again for them. */
    fun unsettled(state: PersonState, outgoing: List<OutgoingText>): Set<String> {
        val inFeed = state.items.mapNotNull { (it as? HistoryItem.Text)?.text }
        val fresh = outgoing.mapNotNull { it.sent }
        return (inFeed + fresh)
            .filter { it.direction == TextDirection.OUTGOING && it.status in UNSETTLED }
            .mapTo(HashSet()) { it.id }
    }

    /** Incoming texts in the feed the owner has not opened. */
    fun hasUnread(state: PersonState): Boolean =
        state.items.any { it is HistoryItem.Text && it.text.direction == TextDirection.INCOMING && !it.text.read }

    private val UNSETTLED = setOf(TextStatus.SENDING, TextStatus.QUEUED, TextStatus.SENT)
}
