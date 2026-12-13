package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.data.RingWindow.Companion.DAY_MINUTES
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class ScheduleEditingTest {
    private val office = RingSchedule("s1", "Office", listOf(0, 1, 2, 3, 4), 9 * 60, 17 * 60, enabled = true)
    private val late = RingSchedule("s2", "Late", listOf(4), 22 * 60, 2 * 60, enabled = true)

    @Test
    fun `a new schedule is weekdays 9 to 5, on, with a free name and id`() {
        val fresh = ScheduleEditing.newSchedule(emptyList(), Random(1))
        assertEquals("Schedule 1", fresh.name)
        assertEquals(ScheduleEditing.WEEKDAYS, fresh.days)
        assertEquals(9 * 60, fresh.start)
        assertEquals(17 * 60, fresh.end)
        assertTrue(fresh.enabled)
        assertTrue(fresh.id.matches(Regex("s[a-z0-9]{8}")))
        val next = ScheduleEditing.newSchedule(listOf(office, office.copy(id = "s3", name = "Schedule 3")), Random(1))
        assertEquals("Schedule 4", next.name)
        assertNotEquals(office.id, next.id)
    }

    @Test
    fun `problems match the server's rules`() {
        assertNull(ScheduleEditing.problem(listOf(office), office))
        assertEquals(ScheduleProblem.NO_NAME, ScheduleEditing.problem(emptyList(), office.copy(name = "  ")))
        assertEquals(ScheduleProblem.NO_DAYS, ScheduleEditing.problem(emptyList(), office.copy(days = emptyList())))
        assertEquals(ScheduleProblem.SAME_TIMES, ScheduleEditing.problem(emptyList(), office.copy(end = office.start)))
        val full = List(RingSchedule.MAX_SCHEDULES) { office.copy(id = "s$it") }
        assertEquals(ScheduleProblem.TOO_MANY, ScheduleEditing.problem(full, office.copy(id = "new")))
        // Editing one already in a full list is fine.
        assertNull(ScheduleEditing.problem(full, full[3].copy(name = "x")))
    }

    @Test
    fun `a schedule may run past midnight`() {
        assertNull(ScheduleEditing.problem(emptyList(), late))
        assertTrue(late.crossesMidnight)
        assertFalse(office.crossesMidnight)
    }

    @Test
    fun `a picked end of midnight is the end of the same day, not the next`() {
        val evening = ScheduleEditing.withEnd(office.copy(start = 20 * 60), 0)
        assertEquals(DAY_MINUTES, evening.end)
        assertFalse(evening.crossesMidnight)
        val allDay = ScheduleEditing.withEnd(ScheduleEditing.withStart(office, 0), 0)
        assertEquals(0, allDay.start)
        assertEquals(DAY_MINUTES, allDay.end)
        assertNull(ScheduleEditing.problem(emptyList(), allDay))
    }

    @Test
    fun `days toggle on and off and stay sorted`() {
        val one = ScheduleEditing.toggleDay(office, 6)
        assertEquals(listOf(0, 1, 2, 3, 4, 6), one.days)
        assertEquals(listOf(1, 2, 3, 4, 6), ScheduleEditing.toggleDay(one, 0).days)
    }

    @Test
    fun `names are cut to the length the server takes`() {
        assertEquals(RingSchedule.MAX_NAME_LENGTH, ScheduleEditing.rename(office, "x".repeat(60)).name.length)
    }

    @Test
    fun `upsert replaces in place or adds at the end, trimming the name`() {
        assertEquals(listOf(office.copy(name = "Shop"), late), ScheduleEditing.upsert(listOf(office, late), office.copy(name = " Shop ")))
        val added = office.copy(id = "s9")
        assertEquals(listOf(office, late, added), ScheduleEditing.upsert(listOf(office, late), added))
    }

    @Test
    fun `remove and switch touch only the schedule with that id`() {
        assertEquals(listOf(late), ScheduleEditing.remove(listOf(office, late), "s1"))
        assertEquals(listOf(office, late.copy(enabled = false)), ScheduleEditing.setEnabled(listOf(office, late), "s2", false))
    }
}
