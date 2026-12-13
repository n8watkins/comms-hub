package dev.n8builds.commshub.ui.texts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The part counter, by the server's rule (docs/texting-api.md, `text_too_long`). */
class SmsPartsTest {

    @Test
    fun `plain text is 160 in one part, then 153 per part`() {
        assertEquals(1, SmsParts.count("a".repeat(160)).parts)
        assertEquals(2, SmsParts.count("a".repeat(161)).parts)
        assertEquals(2, SmsParts.count("a".repeat(306)).parts)
        assertEquals(3, SmsParts.count("a".repeat(307)).parts)
        assertTrue(SmsParts.count("a".repeat(160)).plain)
    }

    @Test
    fun `plain text may be 612 characters, not 613`() {
        assertEquals(4, SmsParts.count("a".repeat(612)).parts)
        assertTrue(SmsParts.count("a".repeat(612)).fits)
        assertFalse(SmsParts.count("a".repeat(613)).fits)
        assertEquals(612, SmsParts.MAX_PLAIN)
    }

    @Test
    fun `the GSM extension characters count twice`() {
        val count = SmsParts.count("{}[]")
        assertTrue(count.plain)
        assertEquals(8, count.units)
        assertEquals(2, SmsParts.count("€".repeat(81)).parts)
    }

    @Test
    fun `an emoji makes the whole text 70 in one part, then 67`() {
        val one = SmsParts.count("Thanks! 👍")
        assertFalse(one.plain)
        assertEquals(10, one.units)
        assertEquals(1, SmsParts.count("é" + "’".repeat(69)).parts)
        assertEquals(2, SmsParts.count("’".repeat(71)).parts)
    }

    @Test
    fun `special text may be 268 units, not 269`() {
        assertTrue(SmsParts.count("’".repeat(268)).fits)
        assertEquals(4, SmsParts.count("’".repeat(268)).parts)
        assertFalse(SmsParts.count("’".repeat(269)).fits)
        assertEquals(268, SmsParts.MAX_SPECIAL)
        // An emoji is two units.
        assertFalse(SmsParts.count("👍".repeat(135)).fits)
    }

    @Test
    fun `the count is taken on the words as stored`() {
        assertEquals("one\ntwo", SmsParts.clean("  one\r\ntwo\t \u0007"))
        assertEquals(7, SmsParts.count("  one\r\ntwo  ").units)
    }

    @Test
    fun `typing stops at the limit`() {
        val full = "a".repeat(612)
        assertEquals(full, SmsParts.accept(full.dropLast(1), full))
        assertEquals(full, SmsParts.accept(full, full + "b"))
        // One emoji typed into a long plain text would make it UCS-2 and too long: refused.
        assertEquals(full, SmsParts.accept(full, full + "👍"))
    }

    @Test
    fun `a paste is cut to what fits, never inside an emoji`() {
        val pasted = SmsParts.accept("", "a".repeat(700))
        assertEquals(612, pasted.length)
        val emoji = SmsParts.accept("", "👍".repeat(200))
        assertEquals(268, emoji.length)
        assertTrue(emoji.endsWith("👍"))
    }

    @Test
    fun `a text that is somehow over the limit is cut at the next edit`() {
        val tooLong = "a".repeat(700)
        assertEquals(612, SmsParts.accept(tooLong, tooLong.dropLast(1)).length)
    }

    @Test
    fun `the counter shows only near the limit`() {
        assertFalse(SmsParts.showCounter(SmsParts.count("a".repeat(500))))
        assertTrue(SmsParts.showCounter(SmsParts.count("a".repeat(520))))
        assertEquals(92, SmsParts.count("a".repeat(520)).remaining)
        assertFalse(SmsParts.showCounter(SmsParts.count("👍".repeat(100))))
        assertTrue(SmsParts.showCounter(SmsParts.count("👍".repeat(115))))
    }
}
