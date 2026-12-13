package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SaveContactRequestsTest {

    @Test
    fun `the body has the name and number, and the company only when there is one`() {
        assertEquals(
            """{"name":"Alex Example","number":"+15555550123","company":"Example Co"}""",
            SaveContactRequests.body(NewContact("Alex Example", "+15555550123", "Example Co")),
        )
        assertEquals("""{"name":"Alex Example","number":"+15555550123"}""", SaveContactRequests.body(NewContact("Alex Example", "+15555550123", null)))
    }

    @Test
    fun `reads the contact the server saved or already had`() {
        assertEquals(
            SavedContact("Alex Example", "Example Co", true),
            SaveContactRequests.saved("""{"contact":{"name":"Alex Example","organization":"Example Co","personal":false},"created":true}"""),
        )
        assertEquals(
            SavedContact("Blake Sample", null, false),
            SaveContactRequests.saved("""{"contact":{"name":"Blake Sample","organization":null,"personal":true},"created":false}"""),
        )
    }

    @Test
    fun `an answer without a contact name is not a saved contact`() {
        assertNull(SaveContactRequests.saved("""{"contact":{"name":" "},"created":true}"""))
        assertNull(SaveContactRequests.saved("""{"created":true}"""))
        assertNull(SaveContactRequests.saved("<html>"))
        assertNull(SaveContactRequests.saved(null))
    }
}
