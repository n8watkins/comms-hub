package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RingHoursJsonTest {
    private val empty = List(7) { "[]" }.joinToString(",")

    @Test
    fun `reads the server's answer`() {
        val body = """{"takeAll":false,"days":[[{"start":540,"end":1020}],[],[],[],[],[],[{"start":0,"end":1440}]],"saved":true,"updatedAt":"x","ringsNow":true,"reason":"in_hours","message":"Ringing you now."}"""
        val hours = RingHoursJson.read(body)!!
        assertFalse(hours.takeAll)
        assertTrue(hours.saved)
        assertTrue(hours.ringsNow)
        assertEquals("Ringing you now.", hours.message)
        assertEquals(listOf(RingWindow(540, 1020)), hours.days[0])
        assertEquals(listOf(RingWindow(0, 1440)), hours.days[6])
    }

    @Test
    fun `an answer that is not the expected shape is not trusted`() {
        assertNull(RingHoursJson.read(null))
        assertNull(RingHoursJson.read("not json"))
        assertNull(RingHoursJson.read("""{"takeAll":false,"days":[[]],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":"no","days":[$empty],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"days":[$empty],"ringsNow":true}""".replace("[$empty]", "[${List(6) { "[]" }.joinToString(",")}]")))
        assertNull(RingHoursJson.read("""{"takeAll":false,"days":[[{"start":1.5,"end":2}],[],[],[],[],[],[]],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"days":[$empty]}"""))
    }

    @Test
    fun `an unsaved answer says so`() {
        val body = """{"takeAll":false,"days":[$empty],"saved":false,"ringsNow":false,"message":"x"}"""
        assertFalse(RingHoursJson.read(body)!!.saved)
    }

    @Test
    fun `writes the body the server expects`() {
        val days = List(7) { if (it == 0) listOf(RingWindow(540, 1020)) else emptyList() }
        assertEquals(
            """{"takeAll":true,"days":[[{"start":540,"end":1020}],[],[],[],[],[],[]]}""",
            RingHoursJson.body(true, days),
        )
    }
}
