package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.data.RingWindow.Companion.DAY_MINUTES
import dev.n8builds.commshub.system.RequirementState

/** The shape of the week, so the Settings list can say it in a few words. */
sealed interface WeekShape {
    /** No hours on any day: the receptionist takes every call. */
    data object None : WeekShape

    /** The same single window every day. */
    data class EveryDay(val window: RingWindow) : WeekShape

    /** The same single window Monday to Friday, nothing at the weekend. */
    data class Weekdays(val window: RingWindow) : WeekShape

    /** Anything else: how many days have hours. */
    data class SomeDays(val days: Int) : WeekShape
}

/** The live lines under the categories of the Settings list. Pure, so it is unit tested. */
object SettingsSummary {

    fun week(days: List<List<RingWindow>>): WeekShape {
        val withHours = days.count { it.isNotEmpty() }
        if (withHours == 0) return WeekShape.None
        val first = days.first().singleOrNull()
        if (first != null && days.size == 7) {
            if (days.all { it == listOf(first) }) return WeekShape.EveryDay(first)
            if (days.take(5).all { it == listOf(first) } && days.drop(5).all { it.isEmpty() }) return WeekShape.Weekdays(first)
        }
        return WeekShape.SomeDays(withHours)
    }

    /** "9 AM", "12:30 PM", "Midnight": shorter than the editor's "9:00 AM", for the list line. */
    fun shortTime(minute: Int): String {
        if (minute >= DAY_MINUTES || minute == 0) return "Midnight"
        val hour = minute / 60
        val shown = if (hour % 12 == 0) 12 else hour % 12
        val minutes = minute % 60
        val clock = if (minutes == 0) "$shown" else "$shown:${minutes.toString().padStart(2, '0')}"
        // A no-break space keeps "5 PM" together when the line wraps.
        return "$clock ${if (hour < 12) "AM" else "PM"}"
    }

    /** "9 AM to 5 PM". */
    fun shortWindow(window: RingWindow): String = "${shortTime(window.start)} to ${shortTime(window.end)}"

    /**
     * How many things Android must still allow before calls ring reliably: required rows not allowed yet, plus the
     * build made without push. Optional rows (Bluetooth) do not count. The tab bar badge and the Calls tab use it too.
     */
    fun needsAttention(requirements: List<RequirementState>, pushConfigured: Boolean): Int =
        requirements.count { !it.satisfied && !it.optional } + if (pushConfigured) 0 else 1
}
