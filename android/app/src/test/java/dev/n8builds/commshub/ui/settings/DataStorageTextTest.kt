package dev.n8builds.commshub.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class DataStorageTextTest {

    private val mb = 1024L * 1024L

    @Test
    fun `sizes read the way the screen shows them`() {
        assertEquals("0 MB", DataStorageText.size(0))
        assertEquals("0.1 MB", DataStorageText.size(200))
        assertEquals("0.5 MB", DataStorageText.size(mb / 2))
        assertEquals("1.4 MB", DataStorageText.size(mb * 14 / 10))
        assertEquals("3 MB", DataStorageText.size(mb * 3))
        assertEquals("20 MB", DataStorageText.size(20 * mb))
        assertEquals("48 MB", DataStorageText.size(48 * mb + 1000))
        assertEquals("1.2 GB", DataStorageText.size(1229 * mb))
    }

    @Test
    fun `days read in the phone's zone, with the year only when it is not this one`() {
        val now = Instant.parse("2026-12-13T18:00:00Z")
        val la = ZoneId.of("America/Los_Angeles")
        assertEquals("Nov 30", DataStorageText.day("2026-11-30T18:00:00Z", now, la))
        // 03:00 UTC on Dec 1 is still Nov 30 in Los Angeles.
        assertEquals("Nov 30", DataStorageText.day("2026-12-01T03:00:00Z", now, la))
        assertEquals("Aug 3, 2025", DataStorageText.day("2025-08-03T17:00:00Z", now, la))
        assertNull(DataStorageText.day(null, now, la))
        assertNull(DataStorageText.day("yesterday", now, la))
    }

    @Test
    fun `counts group thousands`() {
        assertEquals("12", DataStorageText.count(12))
        assertEquals("4,210", DataStorageText.count(4210))
    }

    @Test
    fun `lists join with commas and and`() {
        assertEquals("", DataStorageText.join(emptyList()))
        assertEquals("4 calls", DataStorageText.join(listOf("4 calls")))
        assertEquals("4 calls and 2 recordings", DataStorageText.join(listOf("4 calls", "2 recordings")))
        assertEquals("4 calls, 2 recordings and 3 transcripts", DataStorageText.join(listOf("4 calls", "2 recordings", "3 transcripts")))
    }
}
