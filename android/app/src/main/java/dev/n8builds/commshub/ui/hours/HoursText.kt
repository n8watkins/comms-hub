package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.data.RingWindow.Companion.DAY_MINUTES
import dev.n8builds.commshub.hub.HubError
import java.time.DayOfWeek
import java.time.format.TextStyle
import java.util.Locale

/** What went wrong, in the three ways the screen words differently. */
enum class HoursProblem { OFFLINE, UNREACHABLE, OTHER }

/** Texts for the Hours section. Pure, so it is unit tested. */
object HoursText {

    /** "9:00 AM", "12:30 PM". The clock is written by hand so it never depends on the phone's locale data. */
    fun time(minute: Int): String {
        val hour = (minute / 60) % 24
        val shown = if (hour % 12 == 0) 12 else hour % 12
        return "$shown:${(minute % 60).toString().padStart(2, '0')} ${if (hour < 12) "AM" else "PM"}"
    }

    /** The end of a window: the end of the day reads "Midnight". */
    fun endTime(minute: Int): String = if (minute >= DAY_MINUTES) "Midnight" else time(minute)

    /** "9:00 AM to 5:00 PM". */
    fun window(window: RingWindow): String = "${time(window.start)} to ${endTime(window.end)}"

    /** Monday is index 0. */
    fun dayName(index: Int, locale: Locale = Locale.US): String = DayOfWeek.of(index + 1).getDisplayName(TextStyle.FULL, locale)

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
