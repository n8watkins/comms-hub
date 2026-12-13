package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BlockedNumbersParserTest {

    @Test
    fun `reads the list in the order the server sent it`() {
        val body = """
            {"blocked":[
              {"number":"+15555550101","note":"Robocaller","createdAt":"2026-03-02T10:00:00.000Z","lastCallAt":"2026-03-05T09:00:00.000Z","calls":4},
              {"number":"+15555550102","note":null,"createdAt":"2026-03-01T10:00:00.000Z","lastCallAt":null,"calls":0}
            ]}
        """.trimIndent()
        assertEquals(
            listOf(
                BlockedNumber("+15555550101", "Robocaller", "2026-03-02T10:00:00.000Z", "2026-03-05T09:00:00.000Z", 4),
                BlockedNumber("+15555550102", null, "2026-03-01T10:00:00.000Z", null, 0),
            ),
            BlockedNumbersParser.list(body),
        )
    }

    @Test
    fun `an empty list is a list, not a failure`() {
        assertEquals(emptyList<BlockedNumber>(), BlockedNumbersParser.list("""{"blocked":[]}"""))
    }

    @Test
    fun `a row that is not a phone number is dropped and a body that is not the list is unreadable`() {
        val body = """{"blocked":[{"number":"nope"},{"calls":2},"x",{"number":"+15555550103","calls":-3}]}"""
        assertEquals(listOf(BlockedNumber("+15555550103", null, null, null, 0)), BlockedNumbersParser.list(body))
        assertNull(BlockedNumbersParser.list("<html>"))
        assertNull(BlockedNumbersParser.list("""{"calls":[]}"""))
        assertNull(BlockedNumbersParser.list(null))
    }
}
