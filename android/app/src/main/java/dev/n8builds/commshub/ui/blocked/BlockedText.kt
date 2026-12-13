package dev.n8builds.commshub.ui.blocked

import java.time.DateTimeException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The small facts under a blocked number. Pure, so it is unit tested. */
object BlockedText {

    /** "Dec 3", or "Dec 3, 2025" for another year; null when the server sent no readable date. */
    fun day(iso: String?, now: Instant, zone: ZoneId): String? {
        val instant = try {
            iso?.let(Instant::parse)
        } catch (_: DateTimeException) {
            null
        } ?: return null
        val date = instant.atZone(zone).toLocalDate()
        val sameYear = date.year == now.atZone(zone).year
        return date.format(DateTimeFormatter.ofPattern(if (sameYear) "MMM d" else "MMM d, yyyy", Locale.US))
    }
}
