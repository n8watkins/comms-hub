package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.system.RequirementState

/** The live lines under the categories of the Settings list. Pure, so it is unit tested. */
object SettingsSummary {

    /** The schedules that ring the owner: the ones switched on. */
    fun activeSchedules(schedules: List<RingSchedule>): List<RingSchedule> = schedules.filter { it.enabled }

    /**
     * How many things Android must still allow before calls ring reliably: required rows not allowed yet, plus the
     * build made without push. Optional rows (Bluetooth) do not count. The tab bar badge and the Calls tab use it too.
     */
    fun needsAttention(requirements: List<RequirementState>, pushConfigured: Boolean): Int =
        requirements.count { !it.satisfied && !it.optional } + if (pushConfigured) 0 else 1
}
