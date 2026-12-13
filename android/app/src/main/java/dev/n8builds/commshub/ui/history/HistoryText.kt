package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.phone.PhoneNumbers
import java.time.DateTimeException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** How a call ended, in the words the screens use. */
enum class Outcome { ANSWERED, MISSED, VOICEMAIL, RECEPTIONIST, BLOCKED, OUTGOING, OTHER }

/** Which day a call fell on, relative to now. */
enum class DayKind { TODAY, YESTERDAY, WEEKDAY, DATE }

/** When a call happened. [label] is the clock time for [DayKind.TODAY], the weekday or date otherwise; empty for yesterday. */
data class WhenText(val day: DayKind, val label: String)

/** One day heading of a list. [kind] is [DayKind.DATE] for every day older than yesterday. */
data class DayGroup(val kind: DayKind, val date: LocalDate)

/** Which sentence explains a failed request. */
enum class ProblemKind { OFFLINE, UNREACHABLE, OTHER }

/** Row and header text for the call list and detail screens. Pure, so it is unit tested. */
object HistoryText {

    fun outcome(kind: CallKind): Outcome = when (kind) {
        CallKind.HUMAN -> Outcome.ANSWERED
        CallKind.MISSED -> Outcome.MISSED
        CallKind.VOICEMAIL -> Outcome.VOICEMAIL
        CallKind.ASSISTANT -> Outcome.RECEPTIONIST
        CallKind.BLOCKED -> Outcome.BLOCKED
        CallKind.OUTGOING -> Outcome.OUTGOING
        CallKind.OTHER -> Outcome.OTHER
    }

    fun direction(kind: CallKind): Direction = when (kind) {
        CallKind.OUTGOING -> Direction.OUTGOING
        CallKind.MISSED -> Direction.MISSED
        CallKind.BLOCKED -> Direction.BLOCKED
        else -> Direction.INCOMING
    }

    /** The letter inside an avatar: the first letter of the name, upper case; null when there is no name or it starts with a digit or symbol (a number is not a person). */
    fun avatarLetter(item: CallItem): String? =
        item.name?.trim()?.firstOrNull()?.takeIf { it.isLetter() }?.uppercaseChar()?.toString()

    /** Whether a failed "mark read" is worth a message: every refusal but a signed-out session, which signs the owner out instead. */
    fun seenFailureShown(error: HubError): Boolean = error != HubError.SessionRevoked

    fun problem(error: HubError): ProblemKind = when (error) {
        HubError.NoNetwork -> ProblemKind.OFFLINE
        HubError.Unreachable -> ProblemKind.UNREACHABLE
        else -> ProblemKind.OTHER
    }

    /** Who called: the name when the server has one, else the number as shown elsewhere in the app, else [unknown]. */
    fun title(item: CallItem, unknown: String): String =
        item.name ?: item.from?.let(PhoneNumbers::formatForDisplay) ?: unknown

    /** The number under a name; null when the title already is the number, or the number was withheld. */
    fun numberLine(item: CallItem): String? =
        if (item.name == null) null else item.from?.let(PhoneNumbers::formatForDisplay)

    /** True when there is a recording or voicemail to play, or one still being saved. */
    fun hasAudio(item: CallItem): Boolean = item.audio != AudioStatus.NONE

    /** "2:05" for a call length, or null when the server has none or it was zero. */
    fun duration(secs: Int?): String? =
        secs?.takeIf { it > 0 }?.let { clock(it * 1000L) }

    /** Minutes and seconds ("0:07", "12:30"), or with hours ("1:02:03") from one hour up. */
    fun clock(millis: Long): String {
        val total = (millis.coerceAtLeast(0) / 1000)
        val hours = total / 3600
        val minutes = (total % 3600) / 60
        val seconds = total % 60
        return if (hours > 0) "%d:%02d:%02d".format(Locale.ROOT, hours, minutes, seconds) else "%d:%02d".format(Locale.ROOT, minutes, seconds)
    }

    /** The short "when" of a list row. A time that cannot be read gives null. */
    fun whenText(startedAt: String, now: Instant, zone: ZoneId, locale: Locale): WhenText? {
        val then = parse(startedAt) ?: return null
        val thenDay = then.atZone(zone).toLocalDate()
        val today = now.atZone(zone).toLocalDate()
        val daysAgo = Duration.between(thenDay.atStartOfDay(), today.atStartOfDay()).toDays()
        return when {
            daysAgo <= 0 -> WhenText(DayKind.TODAY, DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(zone).format(then))
            daysAgo == 1L -> WhenText(DayKind.YESTERDAY, "")
            daysAgo < 7 -> WhenText(DayKind.WEEKDAY, DateTimeFormatter.ofPattern("EEEE", locale).withZone(zone).format(then))
            thenDay.year == today.year -> WhenText(DayKind.DATE, DateTimeFormatter.ofPattern("MMM d", locale).withZone(zone).format(then))
            else -> WhenText(DayKind.DATE, DateTimeFormatter.ofPattern("MMM d, yyyy", locale).withZone(zone).format(then))
        }
    }

    /** The clock time alone ("6:39 PM"), for rows that sit under a day heading; null when the time cannot be read. */
    fun timeOfDay(startedAt: String, zone: ZoneId, locale: Locale): String? {
        val then = parse(startedAt) ?: return null
        return DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(zone).format(then)
    }

    /** The day a call fell on, for the day headings of a list; null when the time cannot be read. */
    fun dayOf(startedAt: String, now: Instant, zone: ZoneId): DayGroup? {
        val then = parse(startedAt) ?: return null
        val date = then.atZone(zone).toLocalDate()
        val today = now.atZone(zone).toLocalDate()
        return when (Duration.between(date.atStartOfDay(), today.atStartOfDay()).toDays()) {
            0L -> DayGroup(DayKind.TODAY, date)
            1L -> DayGroup(DayKind.YESTERDAY, date)
            else -> DayGroup(DayKind.DATE, date)
        }
    }

    /** The heading text for a day other than today and yesterday: "Wednesday, Dec 2", with the year when it is not this year. */
    fun dateHeading(date: LocalDate, now: Instant, zone: ZoneId, locale: Locale): String {
        val pattern = if (date.year == now.atZone(zone).year) "EEEE, MMM d" else "EEEE, MMM d, yyyy"
        return DateTimeFormatter.ofPattern(pattern, locale).format(date)
    }

    /** The full date and time for the detail header, or null when it cannot be read. */
    fun fullWhen(startedAt: String, zone: ZoneId, locale: Locale): String? {
        val then = parse(startedAt) ?: return null
        return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale).withZone(zone).format(then)
    }

    private fun parse(value: String): Instant? = try {
        Instant.parse(value)
    } catch (_: DateTimeException) {
        null
    }
}

/** Seek bar arithmetic for the player. Pure, so it is unit tested. */
object PlaybackMath {
    /** How far into the recording, from 0 to 1; 0 while the length is unknown. */
    fun fraction(positionMs: Long, durationMs: Long): Float =
        if (durationMs <= 0) 0f else (positionMs.toFloat() / durationMs).coerceIn(0f, 1f)

    /** The position a seek bar value stands for. */
    fun position(fraction: Float, durationMs: Long): Long =
        (fraction.coerceIn(0f, 1f) * durationMs).toLong().coerceIn(0, durationMs.coerceAtLeast(0))
}
