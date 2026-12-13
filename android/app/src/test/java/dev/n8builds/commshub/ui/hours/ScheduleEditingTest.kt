package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingWindow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScheduleEditingTest {
    private fun w(startHour: Int, endHour: Int) = RingWindow(startHour * 60, endHour * 60)
    private val nine = w(9, 17)

    @Test
    fun `a new day starts with nine to five`() {
        assertEquals(nine, ScheduleEditing.suggestion(emptyList()))
    }

    @Test
    fun `a new window goes into the free stretch after the last one`() {
        assertEquals(RingWindow(17 * 60, 19 * 60), ScheduleEditing.suggestion(listOf(nine)))
        // Little room left: it takes what is there.
        assertEquals(RingWindow(23 * 60, 24 * 60), ScheduleEditing.suggestion(listOf(w(8, 23))))
    }

    @Test
    fun `there is no suggestion when the day is full or has no room`() {
        assertNull(ScheduleEditing.suggestion(listOf(w(0, 24))))
        assertNull(ScheduleEditing.suggestion(listOf(w(0, 5), w(6, 10), w(11, 15), w(16, 20))))
    }

    @Test
    fun `adding keeps a day sorted and removing drops the right one`() {
        val days = ScheduleEditing.add(ScheduleEditing.empty(), 2, w(13, 17))
        val two = ScheduleEditing.add(days, 2, w(8, 12))
        assertEquals(listOf(w(8, 12), w(13, 17)), two[2])
        assertEquals(listOf(w(13, 17)), ScheduleEditing.remove(two, 2, 0)[2])
        // The other days are untouched.
        assertEquals(emptyList<RingWindow>(), two[0])
    }

    @Test
    fun `replacing changes one window and keeps the order`() {
        val days = ScheduleEditing.add(ScheduleEditing.add(ScheduleEditing.empty(), 0, w(8, 10)), 0, w(12, 14))
        val moved = ScheduleEditing.replace(days, 0, 0, w(15, 16))
        assertEquals(listOf(w(12, 14), w(15, 16)), moved[0])
    }

    @Test
    fun `an end at midnight on the picker is the end of the day`() {
        val days = ScheduleEditing.add(ScheduleEditing.empty(), 1, RingWindow(20 * 60, 0))
        assertEquals(RingWindow(20 * 60, 1440), days[1][0])
    }

    @Test
    fun `problems are found before anything is sent`() {
        val day = listOf(w(9, 12), w(13, 17))
        assertNull(ScheduleEditing.problem(day, null, w(18, 20)))
        assertEquals(WindowProblem.ENDS_BEFORE_START, ScheduleEditing.problem(day, null, w(20, 18)))
        assertEquals(WindowProblem.ENDS_BEFORE_START, ScheduleEditing.problem(day, null, w(18, 18)))
        assertEquals(WindowProblem.OVERLAPS, ScheduleEditing.problem(day, null, w(11, 14)))
        // Touching is fine.
        assertNull(ScheduleEditing.problem(day, null, w(12, 13)))
        // Editing a window may overlap its own old place.
        assertNull(ScheduleEditing.problem(day, 0, w(8, 12)))
        assertEquals(WindowProblem.OVERLAPS, ScheduleEditing.problem(day, 0, w(8, 14)))
        // Midnight as an end is allowed; as a start-of-day end it is read as 24:00.
        assertNull(ScheduleEditing.problem(day, null, RingWindow(20 * 60, 0)))
    }

    @Test
    fun `a fifth window is refused`() {
        val full = listOf(w(0, 1), w(2, 3), w(4, 5), w(6, 7))
        assertEquals(WindowProblem.TOO_MANY, ScheduleEditing.problem(full, null, w(8, 9)))
        assertNull(ScheduleEditing.problem(full, 3, w(6, 8)))
    }

    @Test
    fun `copy Monday to weekdays leaves the weekend alone`() {
        var days = ScheduleEditing.empty()
        days = ScheduleEditing.add(days, 0, nine)
        days = ScheduleEditing.add(days, 2, w(10, 11))
        days = ScheduleEditing.add(days, 5, w(12, 13))
        val copied = ScheduleEditing.copyMondayToWeekdays(days)
        for (d in 0..4) assertEquals(listOf(nine), copied[d])
        assertEquals(listOf(w(12, 13)), copied[5])
        assertEquals(emptyList<RingWindow>(), copied[6])
    }

    @Test
    fun `copying an empty Monday clears the weekdays, and a matching week needs no copy`() {
        var days = ScheduleEditing.empty()
        days = ScheduleEditing.add(days, 3, nine)
        assertFalse(ScheduleEditing.weekdaysAlreadyMatchMonday(days))
        assertEquals(ScheduleEditing.empty(), ScheduleEditing.copyMondayToWeekdays(days))
        assertTrue(ScheduleEditing.weekdaysAlreadyMatchMonday(ScheduleEditing.copyMondayToWeekdays(days)))
    }
}
