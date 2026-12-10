package dev.n8builds.commshub.call

import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus
import org.junit.Assert.assertEquals
import org.junit.Test

class DialPolicyTest {

    private fun place(e164: String) = DialDecision.Place(e164)
    private fun refused(problem: DialProblem) = DialDecision.Refused(problem)

    @Test
    fun `US and Canadian numbers are placed in E164 in every usual spelling`() {
        val expected = place("+12125550123")
        listOf("2125550123", "12125550123", "+12125550123", "(212) 555-0123", "212.555.0123", " 1-212-555-0123 ")
            .forEach { assertEquals(it, expected, DialPolicy.check(it)) }
        assertEquals(place("+14165550123"), DialPolicy.check("416 555 0123")) // Toronto
    }

    @Test
    fun `toll free numbers are placed`() {
        listOf("800", "833", "844", "855", "866", "877", "888").forEach {
            assertEquals(place("+1${it}5550123"), DialPolicy.check("${it}5550123"))
        }
    }

    @Test
    fun `emergency and crisis numbers go to the phone's own dialer`() {
        listOf("911", "112", "999", "000", "933", "988").forEach {
            assertEquals(DialDecision.Emergency(it), DialPolicy.check(it))
        }
        assertEquals(DialDecision.Emergency("911"), DialPolicy.check(" 9-1-1 "))
    }

    @Test
    fun `service codes, star codes and junk are refused`() {
        assertEquals(refused(DialProblem.SERVICE_CODE), DialPolicy.check("411"))
        assertEquals(refused(DialProblem.SERVICE_CODE), DialPolicy.check("611"))
        assertEquals(refused(DialProblem.STAR_CODE), DialPolicy.check("*672125550123"))
        assertEquals(refused(DialProblem.STAR_CODE), DialPolicy.check("#31#"))
        listOf("", "   ", "abc", "+", "555", "21255501234", "1125550123", "2120550123", "4115550123")
            .forEach { assertEquals(it, refused(DialProblem.INVALID), DialPolicy.check(it)) }
    }

    @Test
    fun `international numbers are refused`() {
        listOf("+442071234567", "+33123456789", "011442071234567").forEach {
            assertEquals(it, refused(DialProblem.INTERNATIONAL), DialPolicy.check(it))
        }
    }

    @Test
    fun `Caribbean and US territory numbers are refused as billed like international`() {
        listOf("8765550123", "+18095550123", "7875550123", "6715550123", "2425550123").forEach {
            assertEquals(it, refused(DialProblem.OUTSIDE_US_CA), DialPolicy.check(it))
        }
    }

    @Test
    fun `premium and special rate numbers are refused`() {
        listOf("9005550123", "+19005550123", "2129765555", "5005550123", "7005550123", "8805550123", "8225550123")
            .forEach { assertEquals(it, refused(DialProblem.PREMIUM), DialPolicy.check(it)) }
    }

    @Test
    fun `not connected says no internet only when the phone is offline`() {
        assertEquals(DialProblem.NO_NETWORK, DialProblems.forStatus(RegistrationStatus.Offline("x", OfflineKind.NO_NETWORK)))
        assertEquals(DialProblem.NOT_CONNECTED, DialProblems.forStatus(RegistrationStatus.Offline("x", OfflineKind.SERVER)))
        assertEquals(DialProblem.NOT_CONNECTED, DialProblems.forStatus(RegistrationStatus.Connecting))
        assertEquals(DialProblem.NOT_CONNECTED, DialProblems.forStatus(RegistrationStatus.Idle))
    }
}
