package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.Meeting
import dev.n8builds.commshub.hub.HubError
import java.time.DateTimeException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** Which day heading a meeting sits under. */
sealed interface MeetingDay {
    data object Today : MeetingDay
    data object Tomorrow : MeetingDay
    data class On(val date: LocalDate) : MeetingDay

    /** A hold that has no time yet. */
    data object Undated : MeetingDay
}

/** Row and heading text for the meetings list and the "Booked" line of a call. Pure, so it is unit tested. */
object MeetingText {

    fun parse(value: String?): Instant? = try {
        value?.let(Instant::parse)
    } catch (_: DateTimeException) {
        null
    }

    fun dayOf(startsAt: String?, now: Instant, zone: ZoneId): MeetingDay {
        val start = parse(startsAt) ?: return MeetingDay.Undated
        val date = start.atZone(zone).toLocalDate()
        val today = now.atZone(zone).toLocalDate()
        return when (Duration.between(today.atStartOfDay(), date.atStartOfDay()).toDays()) {
            // A meeting that has just begun still counts as today.
            in Long.MIN_VALUE..0L -> MeetingDay.Today
            1L -> MeetingDay.Tomorrow
            else -> MeetingDay.On(date)
        }
    }

    /** "Thursday, Dec 11", with the year when it is not this year. */
    fun dateHeading(date: LocalDate, now: Instant, zone: ZoneId, locale: Locale): String {
        val pattern = if (date.year == now.atZone(zone).year) "EEEE, MMM d" else "EEEE, MMM d, yyyy"
        return DateTimeFormatter.ofPattern(pattern, locale).format(date)
    }

    /** "10:30 AM", or null when the meeting has no readable time. */
    fun timeOfDay(startsAt: String?, zone: ZoneId, locale: Locale): String? {
        val start = parse(startsAt) ?: return null
        return DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(zone).format(start)
    }

    /** Date and time for a one-line mention ("Dec 11, 2026, 10:30 AM"), or null when unreadable. */
    fun fullWhen(startsAt: String?, zone: ZoneId, locale: Locale): String? {
        val start = parse(startsAt) ?: return null
        return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale).withZone(zone).format(start)
    }

    /** The server's own sentence when it refused a confirm or decline, or null when it has none (the screen then gives the general reason). */
    fun refusal(error: HubError): String? = when (error) {
        is HubError.Refused -> error.message.takeIf { it.isNotBlank() }
        is HubError.NotSetUp -> error.message.takeIf { it.isNotBlank() }
        else -> null
    }

    /** "30 min", "1 h", "1 h 30 min"; null when there is no end or it is not after the start. */
    fun length(meeting: Meeting): String? {
        val start = parse(meeting.startsAt) ?: return null
        val end = parse(meeting.endsAt) ?: return null
        val minutes = Duration.between(start, end).toMinutes()
        if (minutes <= 0) return null
        val hours = minutes / 60
        val rest = minutes % 60
        return when {
            hours == 0L -> "$rest min"
            rest == 0L -> "$hours h"
            else -> "$hours h $rest min"
        }
    }
}
