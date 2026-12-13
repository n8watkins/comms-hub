package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.phone.PhoneNumbers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContactTextTest {

    private fun contact(name: String, org: String? = null, vararg numbers: String) =
        ContactItem("c1", name, org, false, numbers.toList())

    @Test
    fun `the subtitle has the organization and the first number with how many more`() {
        val number = PhoneNumbers.formatForDisplay("+15555550101")
        assertEquals("Example Staffing · $number", ContactText.subtitle(contact("A", "Example Staffing", "+15555550101")))
        assertEquals(number, ContactText.subtitle(contact("A", null, "+15555550101")))
    }

    @Test
    fun `more numbers add a count`() {
        val text = ContactText.subtitle(contact("A", null, "+15555550101", "+15555550102", "+15555550103"))
        assertTrue(text.endsWith(" +2"))
    }

    @Test
    fun `the number line never breaks inside the number`() {
        val line = ContactText.numberLine(contact("A", "Example Staffing", "+15555550101", "+15555550102"))!!
        assertTrue("no plain space inside the number", ' ' !in line)
        assertEquals(PhoneNumbers.formatForDisplay("+15555550101").replace(' ', ' ') + " +1", line)
        assertEquals(null, ContactText.numberLine(contact("A", "Example Staffing")))
    }

    @Test
    fun `the avatar letter skips symbols and falls back to a hash`() {
        assertEquals("A", ContactText.initial(contact("avery")))
        assertEquals("B", ContactText.initial(contact("\"bob\"")))
        assertEquals("#", ContactText.initial(contact("...")))
    }
}
