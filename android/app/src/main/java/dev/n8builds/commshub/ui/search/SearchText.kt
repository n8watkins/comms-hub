package dev.n8builds.commshub.ui.search

import dev.n8builds.commshub.ui.history.DayKind
import dev.n8builds.commshub.ui.history.HistoryText
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/** Row text of the search results. Pure, so it is unit tested. */
object SearchText {

    /** "Today, 9:12 AM", "Yesterday, 6:39 PM", "Tuesday, 11:20 AM" or "Dec 2, 9:12 AM"; null when the time cannot be read. */
    fun whenLabel(startedAt: String, now: Instant, zone: ZoneId, locale: Locale, today: String, yesterday: String): String? {
        val day = HistoryText.whenText(startedAt, now, zone, locale) ?: return null
        val time = HistoryText.timeOfDay(startedAt, zone, locale) ?: return null
        val heading = when (day.day) {
            DayKind.TODAY -> today
            DayKind.YESTERDAY -> yesterday
            else -> day.label
        }
        // A time stays in one piece, so a large font wraps before it, never inside "9:12 AM".
        return "$heading, ${time.replace(' ', '\u00A0')}"
    }
}
