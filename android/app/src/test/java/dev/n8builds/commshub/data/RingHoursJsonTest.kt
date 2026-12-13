package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RingHoursJsonTest {
    private val empty = List(7) { "[]" }.joinToString(",")
    private val office = """{"id":"s1","name":"Office","days":[0,1,2,3,4],"start":540,"end":1020,"enabled":true}"""

    @Test
    fun `reads the server's answer`() {
        val body = """{"takeAll":false,"schedules":[$office,{"id":"s2","name":"Late","days":[6,4],"start":1320,"end":120,"enabled":false}],""" +
            """"days":[$empty],"saved":true,"updatedAt":"x","ringsNow":true,"reason":"in_hours","message":"Ringing you now."}"""
        val hours = RingHoursJson.read(body)!!
        assertFalse(hours.takeAll)
        assertTrue(hours.saved)
        assertTrue(hours.ringsNow)
        assertEquals("Ringing you now.", hours.message)
        assertEquals(
            listOf(
                RingSchedule("s1", "Office", listOf(0, 1, 2, 3, 4), 540, 1020, enabled = true),
                RingSchedule("s2", "Late", listOf(4, 6), 1320, 120, enabled = false),
            ),
            hours.schedules,
        )
        assertTrue(hours.schedules[1].crossesMidnight)
    }

    @Test
    fun `an answer from a server older than schedules is read as schedules`() {
        val body = """{"takeAll":true,"days":[[{"start":540,"end":1020}],[{"start":540,"end":1020}],[],[],[],[],[{"start":0,"end":1440}]],"saved":true,"ringsNow":false,"message":"x"}"""
        val hours = RingHoursJson.read(body)!!
        assertTrue(hours.takeAll)
        assertEquals(
            listOf(
                RingSchedule("s1", "Hours 1", listOf(6), 0, 1440, enabled = true),
                RingSchedule("s2", "Hours 2", listOf(0, 1), 540, 1020, enabled = true),
            ),
            hours.schedules,
        )
        val single = RingHoursJson.schedulesFromDays(List(7) { if (it < 5) listOf(RingWindow(540, 1020)) else emptyList() })
        assertEquals(listOf(RingSchedule("s1", "Ring me", listOf(0, 1, 2, 3, 4), 540, 1020, enabled = true)), single)
    }

    @Test
    fun `an answer that is not the expected shape is not trusted`() {
        assertNull(RingHoursJson.read(null))
        assertNull(RingHoursJson.read("not json"))
        assertNull(RingHoursJson.read("""{"takeAll":"no","schedules":[],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"schedules":[],"days":[[]]}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"schedules":{},"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"schedules":[${office.replace("540", "5.5")}],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"schedules":[${office.replace("[0,1,2,3,4]", "[7]")}],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"schedules":[${office.replace(",\"enabled\":true", "")}],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false,"days":[[]],"ringsNow":true}"""))
        assertNull(RingHoursJson.read("""{"takeAll":false}"""))
    }

    @Test
    fun `an unsaved answer says so`() {
        val body = """{"takeAll":false,"schedules":[$office],"saved":false,"ringsNow":false,"message":"x"}"""
        assertFalse(RingHoursJson.read(body)!!.saved)
    }

    @Test
    fun `writes the body the server expects`() {
        val schedules = listOf(RingSchedule("s1", "Office", listOf(0, 4), 540, 1020, enabled = false))
        assertEquals(
            """{"takeAll":true,"schedules":[{"id":"s1","name":"Office","days":[0,4],"start":540,"end":1020,"enabled":false}]}""",
            RingHoursJson.body(true, schedules),
        )
    }
}
