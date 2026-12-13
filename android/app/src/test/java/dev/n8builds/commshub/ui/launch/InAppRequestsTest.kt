package dev.n8builds.commshub.ui.launch

import dev.n8builds.commshub.notify.OpenTarget
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The in-process hand-over from the trampoline to MainActivity: once, and only while fresh. */
class InAppRequestsTest {

    @After
    fun empty() {
        InAppRequests.take()
    }

    @Test
    fun `a request is taken once, so a rotation or a second delivery finds nothing`() {
        val dial = AppRequest.Dial("+15555550100", place = true)
        InAppRequests.hand(dial, now = 1_000)
        assertEquals(dial, InAppRequests.take(now = 1_500))
        assertNull(InAppRequests.take(now = 1_600))
    }

    @Test
    fun `nothing waits until the trampoline hands something`() {
        assertNull(InAppRequests.take(now = 5_000))
    }

    @Test
    fun `a request nobody picked up goes stale instead of acting on a later launch`() {
        InAppRequests.hand(AppRequest.Open(OpenTarget.Message("call-1")), now = 1_000)
        assertNull(InAppRequests.take(now = 1_000 + InAppRequests.FRESH_FOR_MILLIS + 1))
        // And it is gone, not kept for the next try.
        assertNull(InAppRequests.take(now = 1_001))
    }

    @Test
    fun `a request from before a clock reset is dropped`() {
        InAppRequests.hand(AppRequest.Dial("+15555550100", place = false), now = 50_000)
        assertNull(InAppRequests.take(now = 10))
    }

    @Test
    fun `a newer request replaces an older one`() {
        InAppRequests.hand(AppRequest.Dial("+15555550100", place = false), now = 1_000)
        val newer = AppRequest.Open(OpenTarget.Texts("+15555550123"))
        InAppRequests.hand(newer, now = 1_100)
        assertEquals(newer, InAppRequests.take(now = 1_200))
    }
}
