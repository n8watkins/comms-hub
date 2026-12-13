package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.RingWindow
import dev.n8builds.commshub.ui.hours.ScheduleEditing
import org.junit.Assert.assertEquals
import org.junit.Test

class SettingsSummaryTest {

    private val nine = RingWindow(9 * 60, 17 * 60)

    @Test
    fun `weekdays only`() {
        assertEquals(WeekShape.Weekdays(nine), SettingsSummary.week(SettingsFixtures.weekdays))
    }

    @Test
    fun `every day`() {
        assertEquals(WeekShape.EveryDay(nine), SettingsSummary.week(List(7) { listOf(nine) }))
    }

    @Test
    fun `no hours at all`() {
        assertEquals(WeekShape.None, SettingsSummary.week(ScheduleEditing.empty()))
    }

    @Test
    fun `mixed days count the days with hours`() {
        val days = SettingsFixtures.weekdays.mapIndexed { i, d -> if (i == 2) listOf(RingWindow(8 * 60, 12 * 60), RingWindow(13 * 60, 18 * 60)) else d }
        assertEquals(WeekShape.SomeDays(5), SettingsSummary.week(days))
        assertEquals(WeekShape.SomeDays(6), SettingsSummary.week(SettingsFixtures.weekdays.mapIndexed { i, d -> if (i == 5) listOf(nine) else d }))
    }

    @Test
    fun `short times drop zero minutes`() {
        assertEquals("9 AM", SettingsSummary.shortTime(9 * 60))
        assertEquals("12:30 PM", SettingsSummary.shortTime(12 * 60 + 30))
        assertEquals("Midnight", SettingsSummary.shortTime(RingWindow.DAY_MINUTES))
        assertEquals("Midnight", SettingsSummary.shortTime(0))
        assertEquals("9 AM to 5 PM", SettingsSummary.shortWindow(nine))
    }

    @Test
    fun `attention counts required rows and missing push, not optional ones`() {
        assertEquals(0, SettingsSummary.needsAttention(SettingsFixtures.allAllowed, pushConfigured = true))
        assertEquals(2, SettingsSummary.needsAttention(SettingsFixtures.twoMissing, pushConfigured = true))
        assertEquals(3, SettingsSummary.needsAttention(SettingsFixtures.twoMissing, pushConfigured = false))
    }
}
