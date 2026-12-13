package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingWindow.Companion.DAY_MINUTES
import dev.n8builds.commshub.hub.HubError
import java.time.DayOfWeek
import java.time.format.TextStyle
import java.util.Locale

/** What went wrong, in the three ways the screen words differently. */
enum class HoursProblem { OFFLINE, UNREACHABLE, OTHER }

/** Which days a schedule is on, in the words the list uses. */
sealed interface DaysShape {
    data object EveryDay : DaysShape
    data object Weekdays : DaysShape
    data object Weekends : DaysShape

    /** Any other set: the short names, "Mon, Wed, Fri". */
    data class Some(val names: String) : DaysShape
}

/** Texts for the Hours screen. Pure, so it is unit tested. */
object HoursText {

    /**
     * "9 AM", "10:30 PM", with a no-break space so a line never ends between the number and AM. The end of the day
     * reads "Midnight". The clock is written by hand so it never depends on the phone's locale data.
     */
    fun time(minute: Int): String {
        if (minute == 0 || minute >= DAY_MINUTES) return "Midnight"
        val hour = minute / 60
        val shown = if (hour % 12 == 0) 12 else hour % 12
        val mins = minute % 60
        val clock = if (mins == 0) "$shown" else "$shown:${mins.toString().padStart(2, '0')}"
        return "$clock ${if (hour < 12) "AM" else "PM"}"
    }

    /** Monday is index 0. */
    fun dayName(index: Int, locale: Locale = Locale.US): String = DayOfWeek.of(index + 1).getDisplayName(TextStyle.FULL, locale)

    /** "M", "T", ... for the day circles. */
    fun dayLetter(index: Int, locale: Locale = Locale.US): String = DayOfWeek.of(index + 1).getDisplayName(TextStyle.NARROW, locale)

    fun days(days: List<Int>, locale: Locale = Locale.US): DaysShape {
        val set = days.toSortedSet()
        return when (set.toList()) {
            ScheduleEditing.EVERY_DAY -> DaysShape.EveryDay
            ScheduleEditing.WEEKDAYS -> DaysShape.Weekdays
            ScheduleEditing.WEEKEND -> DaysShape.Weekends
            else -> DaysShape.Some(set.joinToString(", ") { DayOfWeek.of(it + 1).getDisplayName(TextStyle.SHORT, locale) })
        }
    }

    fun problem(error: HubError): HoursProblem = when (error) {
        HubError.NoNetwork -> HoursProblem.OFFLINE
        HubError.Unreachable, HubError.RateLimited -> HoursProblem.UNREACHABLE
        else -> HoursProblem.OTHER
    }

    /** The server's own sentence when it refused a change, or null when it has none. */
    fun refusal(error: HubError): String? = when (error) {
        is HubError.Refused -> error.message.takeIf { it.isNotBlank() }
        is HubError.NotSetUp -> error.message.takeIf { it.isNotBlank() }
        else -> null
    }
}
