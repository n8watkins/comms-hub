package dev.n8builds.commshub.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Test

class SettingsSummaryTest {

    @Test
    fun `only schedules that are on count as ringing hours`() {
        val schedules = SettingsFixtures.schedules
        assertEquals(schedules.filter { it.enabled }, SettingsSummary.activeSchedules(schedules))
        assertEquals(2, SettingsSummary.activeSchedules(schedules).size)
    }

    @Test
    fun `attention counts required rows and missing push, not optional ones`() {
        assertEquals(0, SettingsSummary.needsAttention(SettingsFixtures.allAllowed, pushConfigured = true))
        assertEquals(2, SettingsSummary.needsAttention(SettingsFixtures.twoMissing, pushConfigured = true))
        assertEquals(3, SettingsSummary.needsAttention(SettingsFixtures.twoMissing, pushConfigured = false))
    }
}
