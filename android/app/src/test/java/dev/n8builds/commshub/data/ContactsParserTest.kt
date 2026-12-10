package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ContactsParserTest {

    private val list = """
        {"contacts":[
          {"id":"c1","name":"Avery Sample","organization":"Example Staffing","personal":false,"numbers":["+15555550101","+15555550103"]},
          {"id":"c2","name":"","organization":null,"personal":true,"numbers":["+15555550102"]},
          {"id":"bad id","name":"Nope","numbers":["+15555550104"]},
          {"id":"c4","name":"No Numbers","numbers":[]},
          {"id":"c5","name":"Bad Number","numbers":["12345"]}
        ],"total":7}
    """.trimIndent()

    @Test
    fun `reads a page and drops rows it cannot use`() {
        val page = ContactsParser.page(list)!!
        assertEquals(listOf("c1", "c2"), page.contacts.map { it.id })
        assertEquals(7, page.total)
        assertEquals(listOf("+15555550101", "+15555550103"), page.contacts[0].numbers)
        assertEquals("Example Staffing", page.contacts[0].organization)
        assertTrue(page.contacts[1].personal)
    }

    @Test
    fun `a contact without a name is shown by its organization or number`() {
        assertEquals("+15555550102", ContactsParser.page(list)!!.contacts[1].name)
        val org = ContactsParser.page("""{"contacts":[{"id":"c9","name":" ","organization":"Org Only","numbers":["+15555550105"]}]}""")!!
        assertEquals("Org Only", org.contacts.single().name)
    }

    @Test
    fun `the total never drops below what is shown, and a missing total counts the rows`() {
        assertEquals(1, ContactsParser.page("""{"contacts":[{"id":"c1","name":"A","numbers":["+15555550101"]}],"total":0}""")!!.total)
        assertEquals(1, ContactsParser.page("""{"contacts":[{"id":"c1","name":"A","numbers":["+15555550101"]}]}""")!!.total)
    }

    @Test
    fun `garbage is not a page`() {
        assertNull(ContactsParser.page(null))
        assertNull(ContactsParser.page("not json"))
        assertNull(ContactsParser.page("""{"nothing":true}"""))
    }

    @Test
    fun `reads one contact with its blocked numbers and recent calls`() {
        val detail = ContactsParser.detail(
            """{"contact":{"id":"c1","name":"Avery Sample","organization":null,"personal":false,
              "numbers":["+15555550101","+15555550103"],"blockedNumbers":["+15555550103"],
              "recentCalls":[{"id":"call-b","startedAt":"2026-03-02T10:00:00.000Z","kind":"human","durationSecs":60},
                             {"id":"call-a","startedAt":"2026-03-01T10:00:00.000Z","kind":"surprise","durationSecs":null},
                             {"id":"","startedAt":"2026-03-01T10:00:00.000Z","kind":"human"}]}}""",
        )!!
        assertEquals(setOf("+15555550103"), detail.blockedNumbers)
        assertEquals(listOf("call-b", "call-a"), detail.recentCalls.map { it.id })
        assertEquals(CallKind.HUMAN, detail.recentCalls[0].kind)
        assertEquals(60, detail.recentCalls[0].durationSecs)
        assertEquals(CallKind.OTHER, detail.recentCalls[1].kind)
        assertNull(detail.recentCalls[1].durationSecs)
    }

    @Test
    fun `a detail without a usable contact is not a detail`() {
        assertNull(ContactsParser.detail("""{"contact":{"id":"c1","numbers":[]}}"""))
        assertNull(ContactsParser.detail("""{}"""))
        assertFalse(ContactsParser.detail("""{"contact":{"id":"c1","name":"A","numbers":["+15555550101"]}}""")!!.blockedNumbers.isNotEmpty())
    }
}
