package dev.n8builds.commshub.ui.meetings

import dev.n8builds.commshub.data.Meeting
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** Whether a chosen new time can be sent. The server checks again; this only keeps an obvious mistake from being sent. */
enum class RescheduleCheck { OK, SAME_AS_NOW, IN_THE_PAST }

/** The pure parts of moving a meeting: the pickers' values, the check and the words. Unit tested. */
object RescheduleRules {

    /** The time the pickers open on: the meeting's own start in the owner's zone, or null when it has none. */
    fun initial(meeting: Meeting, zone: ZoneId): LocalDateTime? =
        MeetingText.parse(meeting.startsAt)?.atZone(zone)?.toLocalDateTime()

    /** The date picker works in UTC midnights: the picker value that shows [date]. */
    fun pickerMillis(date: LocalDate): Long = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()

    /** The day the date picker's value stands for. */
    fun dateOfPicker(millis: Long): LocalDate = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()

    /** A day may be picked when it is today or later in the owner's zone (the picker's own day is a UTC midnight). */
    fun selectable(millis: Long, now: Instant, zone: ZoneId): Boolean = !dateOfPicker(millis).isBefore(now.atZone(zone).toLocalDate())

    /** The instant for a picked day and clock time in the owner's zone. */
    fun combine(date: LocalDate, hour: Int, minute: Int, zone: ZoneId): Instant =
        LocalDateTime.of(date, LocalTime.of(hour, minute)).atZone(zone).toInstant()

    fun check(meeting: Meeting, candidate: Instant, now: Instant): RescheduleCheck = when {
        candidate == MeetingText.parse(meeting.startsAt) -> RescheduleCheck.SAME_AS_NOW
        !candidate.isAfter(now) -> RescheduleCheck.IN_THE_PAST
        else -> RescheduleCheck.OK
    }

    /** "Thursday, Dec 11 at 3:30 PM", with the year when it is not this year. */
    fun dayAndTime(at: Instant, now: Instant, zone: ZoneId, locale: Locale): String {
        val local = at.atZone(zone)
        val pattern = if (local.year == now.atZone(zone).year) "EEEE, MMM d" else "EEEE, MMM d, yyyy"
        val day = DateTimeFormatter.ofPattern(pattern, locale).format(local)
        val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(local)
        // A non-breaking space keeps "3:30 PM" whole when a large font wraps the line.
        return "$day at ${time.replace(' ', ' ').replace(' ', ' ')}"
    }
}
