package dev.n8builds.commshub.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppSettingsTest {

    @Test
    fun `stay connected is on by default, and the choice to turn it off is kept`() {
        val store = MemoryStore()
        assertTrue(AppSettings(store).stayConnected)

        AppSettings(store).stayConnected = false
        assertFalse(AppSettings(store).stayConnected)

        AppSettings(store).stayConnected = true
        assertTrue(AppSettings(store).stayConnected)
        assertTrue(store.values.isEmpty())
    }
}
