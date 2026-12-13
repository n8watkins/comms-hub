package dev.n8builds.commshub.ui.blocked

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BlockedTextTest {
    private val now = Instant.parse("2026-12-12T12:00:00Z")
    private val zone = ZoneId.of("UTC")

    @Test
    fun `this year has no year and another year has one`() {
        assertEquals("Mar 2", BlockedText.day("2026-03-02T10:00:00Z", now, zone))
        assertEquals("Dec 30, 2025", BlockedText.day("2025-12-30T10:00:00Z", now, zone))
    }

    @Test
    fun `no date or an unreadable one gives nothing`() {
        assertNull(BlockedText.day(null, now, zone))
        assertNull(BlockedText.day("yesterday", now, zone))
    }
}
