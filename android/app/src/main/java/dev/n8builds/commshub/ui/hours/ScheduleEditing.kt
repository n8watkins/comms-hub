package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.data.RingWindow.Companion.DAY_MINUTES

/** Why a ring window cannot be kept as typed; the server enforces the same rules. */
enum class WindowProblem { ENDS_BEFORE_START, OVERLAPS, TOO_MANY }

/**
 * Editing the weekly schedule: seven days, Monday first, each a list of ring windows sorted by start.
 * Everything returns a new list; nothing changes in place. Pure, so it is unit tested.
 */
object ScheduleEditing {
    const val MAX_PER_DAY = 4
    const val DAYS = 7

    /** Monday to Friday, as indexes. */
    val WEEKDAYS: IntRange = 0..4

    fun empty(): List<List<RingWindow>> = List(DAYS) { emptyList() }

    /** The window a new row starts with: 9:00 AM to 5:00 PM on an empty day, else the free stretch after the last window. Null when there is no room. */
    fun suggestion(windows: List<RingWindow>): RingWindow? {
        if (windows.size >= MAX_PER_DAY) return null
        if (windows.isEmpty()) return RingWindow(9 * 60, 17 * 60)
        val gaps = gaps(windows).filter { it.end - it.start >= MIN_SUGGESTED }
        val gap = gaps.lastOrNull() ?: return null
        return RingWindow(gap.start, minOf(gap.end, gap.start + SUGGESTED_LENGTH))
    }

    /** The free stretches of the day between the given windows. */
    fun gaps(windows: List<RingWindow>): List<RingWindow> {
        val out = mutableListOf<RingWindow>()
        var cursor = 0
        for (w in windows.sortedBy { it.start }) {
            if (w.start > cursor) out += RingWindow(cursor, w.start)
            cursor = maxOf(cursor, w.end)
        }
        if (cursor < DAY_MINUTES) out += RingWindow(cursor, DAY_MINUTES)
        return out
    }

    /**
     * What is wrong with [window] as the [index]th window of [windows] (null [index]: a new one), or null when it is fine.
     * An end of 0 is read as the end of the day, as a time picker gives it for midnight.
     */
    fun problem(windows: List<RingWindow>, index: Int?, window: RingWindow): WindowProblem? {
        val fixed = normalized(window)
        if (index == null && windows.size >= MAX_PER_DAY) return WindowProblem.TOO_MANY
        if (fixed.start >= fixed.end) return WindowProblem.ENDS_BEFORE_START
        val others = windows.filterIndexed { i, _ -> i != index }
        return if (others.any { fixed.start < it.end && it.start < fixed.end }) WindowProblem.OVERLAPS else null
    }

    fun normalized(window: RingWindow): RingWindow = if (window.end == 0) window.copy(end = DAY_MINUTES) else window

    fun add(days: List<List<RingWindow>>, day: Int, window: RingWindow): List<List<RingWindow>> =
        change(days, day) { (it + normalized(window)).sortedBy(RingWindow::start) }

    fun replace(days: List<List<RingWindow>>, day: Int, index: Int, window: RingWindow): List<List<RingWindow>> =
        change(days, day) { list -> list.mapIndexed { i, w -> if (i == index) normalized(window) else w }.sortedBy(RingWindow::start) }

    fun remove(days: List<List<RingWindow>>, day: Int, index: Int): List<List<RingWindow>> =
        change(days, day) { list -> list.filterIndexed { i, _ -> i != index } }

    /** Gives every day in [to] the same windows as day [from]. */
    fun copy(days: List<List<RingWindow>>, from: Int, to: Iterable<Int>): List<List<RingWindow>> {
        val source = days[from]
        val targets = to.toSet()
        return days.mapIndexed { i, list -> if (i in targets) source else list }
    }

    /** "Copy Monday to weekdays". */
    fun copyMondayToWeekdays(days: List<List<RingWindow>>): List<List<RingWindow>> = copy(days, 0, WEEKDAYS)

    /** True when Tuesday to Friday already hold Monday's windows, so the copy would change nothing. */
    fun weekdaysAlreadyMatchMonday(days: List<List<RingWindow>>): Boolean = copyMondayToWeekdays(days) == days

    private fun change(days: List<List<RingWindow>>, day: Int, edit: (List<RingWindow>) -> List<RingWindow>): List<List<RingWindow>> =
        days.mapIndexed { i, list -> if (i == day) edit(list) else list }

    private const val MIN_SUGGESTED = 30
    private const val SUGGESTED_LENGTH = 120
}
