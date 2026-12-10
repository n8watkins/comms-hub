package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RingtoneSettingTest {

    @Test
    fun `the phone's default until a ringtone is chosen, and back to default when cleared`() {
        val store = MemoryStore()
        assertNull(RingtoneSetting(store).uri)

        RingtoneSetting(store).uri = "content://media/internal/audio/media/42"
        assertEquals("content://media/internal/audio/media/42", RingtoneSetting(store).uri)

        RingtoneSetting(store).uri = null
        assertNull(RingtoneSetting(store).uri)
        assertTrue(store.values.isEmpty())

        RingtoneSetting(store).uri = " "
        assertNull(RingtoneSetting(store).uri)
    }
}
