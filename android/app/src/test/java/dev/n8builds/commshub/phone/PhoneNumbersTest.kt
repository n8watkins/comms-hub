package dev.n8builds.commshub.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneNumbersTest {

    @Test
    fun `US numbers in common shapes become E164`() {
        listOf(
            "5555550100",
            "(555) 555-0100",
            "555-555-0100",
            "555.555.0100",
            " 555 555 0100 ",
            "15555550100",
            "1 (555) 555-0100",
            "+1 555 555 0100",
            "+15555550100",
        ).forEach { input ->
            assertEquals(input, "+15555550100", PhoneNumbers.toE164(input))
        }
    }

    @Test
    fun `international numbers keep their country code`() {
        assertEquals("+442079460958", PhoneNumbers.toE164("+44 20 7946 0958"))
        assertEquals("+442079460958", PhoneNumbers.toE164("011 44 20 7946 0958"))
        assertEquals("+4930123456", PhoneNumbers.toE164("+49 30 123456"))
    }

    @Test
    fun `invalid input is rejected`() {
        listOf(
            "",
            "   ",
            "555",
            "555-0100",
            "0555550100", // area code cannot start with 0
            "1555055010", // 10 digits with a leading 1 is not a NANP number
            "5550550100", // exchange cannot start with 0
            "+1 055 555 0100",
            "+0 123 456 789",
            "+12",
            "+1234567890123456", // 16 digits is longer than E.164 allows
            "555-555-01OO", // letters
            "*67 555 555 0100",
            "+",
        ).forEach { input ->
            assertNull("expected null for '$input'", PhoneNumbers.toE164(input))
        }
    }

    @Test
    fun `isE164 accepts only canonical form`() {
        assertTrue(PhoneNumbers.isE164("+15555550100"))
        assertFalse(PhoneNumbers.isE164("15555550100"))
        assertFalse(PhoneNumbers.isE164("+1 555 555 0100"))
        assertFalse(PhoneNumbers.isE164("(555) 555-0100"))
    }

    @Test
    fun `display form for US and other numbers`() {
        assertEquals("(555) 555-0100", PhoneNumbers.formatForDisplay("+15555550100"))
        assertEquals("(555) 555-0100", PhoneNumbers.formatForDisplay("5555550100"))
        assertEquals("+442079460958", PhoneNumbers.formatForDisplay("+44 20 7946 0958"))
        assertEquals("anonymous", PhoneNumbers.formatForDisplay(" anonymous "))
        assertEquals("1234", PhoneNumbers.formatForDisplay("1234"))
    }

    @Test
    fun `digits are grouped while typing`() {
        assertEquals("", PhoneNumbers.formatAsTyped(""))
        assertEquals("5", PhoneNumbers.formatAsTyped("5"))
        assertEquals("555", PhoneNumbers.formatAsTyped("555"))
        assertEquals("555-5", PhoneNumbers.formatAsTyped("5555"))
        assertEquals("555-5550", PhoneNumbers.formatAsTyped("5555550"))
        assertEquals("(555) 555-01", PhoneNumbers.formatAsTyped("55555501"))
        assertEquals("(555) 555-0100", PhoneNumbers.formatAsTyped("5555550100"))
        assertEquals("1 (555) 555-0100", PhoneNumbers.formatAsTyped("15555550100"))
    }

    @Test
    fun `typed input that is not plain digits is shown as typed`() {
        assertEquals("+4420", PhoneNumbers.formatAsTyped("+4420"))
        assertEquals("*67", PhoneNumbers.formatAsTyped("*67"))
        assertEquals("555555010012", PhoneNumbers.formatAsTyped("555555010012"))
    }
}
