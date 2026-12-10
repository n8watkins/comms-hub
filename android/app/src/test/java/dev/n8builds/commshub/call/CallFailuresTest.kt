package dev.n8builds.commshub.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallFailuresTest {

    @Test
    fun `SIP answers the Worker uses map to plain failures`() {
        assertEquals(CallFailure.BUSY, CallFailures.fromSip(486))
        assertEquals(CallFailure.BUSY, CallFailures.fromSip(600))
        assertEquals(CallFailure.INVALID_NUMBER, CallFailures.fromSip(404))
        assertEquals(CallFailure.INVALID_NUMBER, CallFailures.fromSip(484))
        assertEquals(CallFailure.DECLINED, CallFailures.fromSip(603))
        assertEquals(CallFailure.NO_ANSWER, CallFailures.fromSip(480))
        assertEquals(CallFailure.NO_ANSWER, CallFailures.fromSip(408))
        assertEquals(CallFailure.NO_FUNDS, CallFailures.fromSip(402))
        assertEquals(CallFailure.NOT_ALLOWED, CallFailures.fromSip(403))
        assertEquals(CallFailure.FAILED, CallFailures.fromSip(503))
    }

    @Test
    fun `a normal hang up is not a failure`() {
        assertNull(CallFailures.fromSip(null))
        assertNull(CallFailures.fromSip(200))
        assertNull(CallFailures.fromSip(487))
    }

    @Test
    fun `every server outcome maps, and unknown ones keep the SIP guess`() {
        mapOf(
            "no_answer" to CallFailure.NO_ANSWER,
            "busy" to CallFailure.BUSY,
            "declined" to CallFailure.DECLINED,
            "invalid_number" to CallFailure.INVALID_NUMBER,
            "refused:invalid" to CallFailure.INVALID_NUMBER,
            "not_allowed" to CallFailure.NOT_ALLOWED,
            "no_funds" to CallFailure.NO_FUNDS,
            "failed" to CallFailure.FAILED,
            "refused:emergency" to CallFailure.REFUSED_EMERGENCY,
            "refused:international" to CallFailure.REFUSED_INTERNATIONAL,
            "refused:outside_us_ca" to CallFailure.REFUSED_OUTSIDE_US_CA,
            "refused:premium" to CallFailure.REFUSED_PREMIUM,
            "refused:service_code" to CallFailure.REFUSED_SERVICE_CODE,
        ).forEach { (outcome, failure) -> assertEquals(outcome, failure, CallFailures.fromServer(outcome)) }
        assertNull(CallFailures.fromServer("connected"))
        assertNull(CallFailures.fromServer("cancelled"))
        assertNull(CallFailures.fromServer("something_new"))
        assertNull(CallFailures.fromServer(null))
        assertTrue(CallFailures.isFinal("connected"))
        assertFalse(CallFailures.isFinal(null))
    }

    @Test
    fun `every failure has a title and every dial problem a sentence`() {
        CallFailure.entries.forEach { CallText.failureRes(it) }
        CallFailure.entries.forEach { CallText.failureDetailRes(it) }
        DialProblem.entries.forEach { CallText.dialProblemRes(it) }
    }
}
