package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the call detail says about whether the caller is a contact, for "Save as contact". */
class CallDetailContactTest {

    private fun detail(extra: String) =
        CallHistoryParser.detail("""{"call":{"id":"c1","from":"+15555550123","startedAt":"2026-01-02T15:04:05Z","kind":"assistant"$extra}}""")!!

    @Test
    fun `a caller with no contact is offered the name they gave`() {
        val d = detail(""","name":"Alex Example","contact":null,"contactSuggestion":{"kind":"new","name":"Alex T. Example","organization":"Example Co","hasEmail":false,"status":"open"}""")
        assertFalse(d.inContacts)
        assertEquals("Alex T. Example", d.givenName)
        assertEquals("Example Co", d.givenOrganization)
    }

    @Test
    fun `without a suggestion the name on the call is used`() {
        val d = detail(""","name":"Alex Example","contact":null,"contactSuggestion":null""")
        assertFalse(d.inContacts)
        assertEquals("Alex Example", d.givenName)
        assertNull(d.givenOrganization)
    }

    @Test
    fun `a caller who is a contact is never offered`() {
        assertTrue(detail(""","name":"Alex","contact":{"name":"Alex Example","organization":null,"personal":false}""").inContacts)
    }

    @Test
    fun `a server that says nothing about contacts counts as in contacts`() {
        assertTrue(detail("").inContacts)
    }
}
