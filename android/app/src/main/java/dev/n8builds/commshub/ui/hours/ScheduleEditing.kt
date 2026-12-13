package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.data.RingWindow.Companion.DAY_MINUTES
import kotlin.random.Random

/** Why a schedule cannot be saved as typed; the server enforces the same rules. */
enum class ScheduleProblem { NO_NAME, NO_DAYS, SAME_TIMES, TOO_MANY }

/**
 * Editing the list of schedules. Everything returns a new value; nothing changes in place. Pure, so it is unit tested.
 * A schedule may run past midnight (10 PM to 2 AM): the end is then on the next day, as the server reads it.
 */
object ScheduleEditing {
    /** Monday to Friday, as indexes. */
    val WEEKDAYS: List<Int> = listOf(0, 1, 2, 3, 4)
    val WEEKEND: List<Int> = listOf(5, 6)
    val EVERY_DAY: List<Int> = (0 until RingSchedule.DAYS).toList()

    /** A new schedule: weekdays, 9 AM to 5 PM, on, named "Schedule N" with the first number no other schedule uses. */
    fun newSchedule(existing: List<RingSchedule>, random: Random = Random.Default): RingSchedule {
        val names = existing.map { it.name }.toSet()
        val n = generateSequence(existing.size + 1) { it + 1 }.first { "Schedule $it" !in names }
        val ids = existing.map { it.id }.toSet()
        val id = generateSequence { newId(random) }.first { it !in ids }
        return RingSchedule(id = id, name = "Schedule $n", days = WEEKDAYS, start = 9 * 60, end = 17 * 60, enabled = true)
    }

    /** What stops [schedule] from being saved into [existing], or null when it is fine. */
    fun problem(existing: List<RingSchedule>, schedule: RingSchedule): ScheduleProblem? = when {
        schedule.name.isBlank() -> ScheduleProblem.NO_NAME
        schedule.days.isEmpty() -> ScheduleProblem.NO_DAYS
        schedule.start == schedule.end -> ScheduleProblem.SAME_TIMES
        existing.none { it.id == schedule.id } && existing.size >= RingSchedule.MAX_SCHEDULES -> ScheduleProblem.TOO_MANY
        else -> null
    }

    /** Turns a day on or off in the schedule. */
    fun toggleDay(schedule: RingSchedule, day: Int): RingSchedule =
        schedule.copy(days = if (day in schedule.days) schedule.days - day else (schedule.days + day).sorted())

    /** The name as typed, cut to the length the server takes. */
    fun rename(schedule: RingSchedule, name: String): RingSchedule = schedule.copy(name = name.take(RingSchedule.MAX_NAME_LENGTH))

    fun withStart(schedule: RingSchedule, minute: Int): RingSchedule = schedule.copy(start = minute % DAY_MINUTES)

    /** A picked end of midnight (0) is the end of the day, so 8 PM to midnight stays on one day. */
    fun withEnd(schedule: RingSchedule, minute: Int): RingSchedule = schedule.copy(end = if (minute == 0) DAY_MINUTES else minute)

    /** Replaces the schedule with the same id, or adds it at the end. The name is trimmed. */
    fun upsert(list: List<RingSchedule>, schedule: RingSchedule): List<RingSchedule> {
        val clean = schedule.copy(name = schedule.name.trim())
        return if (list.any { it.id == clean.id }) list.map { if (it.id == clean.id) clean else it } else list + clean
    }

    fun remove(list: List<RingSchedule>, id: String): List<RingSchedule> = list.filterNot { it.id == id }

    fun setEnabled(list: List<RingSchedule>, id: String, on: Boolean): List<RingSchedule> =
        list.map { if (it.id == id) it.copy(enabled = on) else it }

    private fun newId(random: Random): String = "s" + (1..8).map { ID_CHARS[random.nextInt(ID_CHARS.length)] }.joinToString("")

    private const val ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"
}
