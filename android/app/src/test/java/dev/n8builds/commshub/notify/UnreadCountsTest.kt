package dev.n8builds.commshub.notify

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class UnreadCountsTest {

    @Test
    fun `the server's counts are read`() {
        assertEquals(UnreadCounts(3, 1), CountsParser.parse("""{"counts":{"messages":3,"meetings":1}}"""))
        assertEquals(UnreadCounts(0, 0), CountsParser.parse("""{"counts":{"messages":0,"meetings":0}}"""))
    }

    @Test
    fun `a malformed answer is not read as zero`() {
        assertNull(CountsParser.parse(null))
        assertNull(CountsParser.parse("not json"))
        assertNull(CountsParser.parse("""{"messages":3,"meetings":1}"""))
        assertNull(CountsParser.parse("""{"counts":{"messages":3}}"""))
        assertNull(CountsParser.parse("""{"counts":{"messages":-1,"meetings":0}}"""))
        assertNull(CountsParser.parse("""{"counts":{"messages":1.5,"meetings":0}}"""))
        assertNull(CountsParser.parse("""{"counts":{"messages":"3","meetings":0}}"""))
    }

    @Test
    fun `a badge shows the number, nothing at zero, and caps at 99+`() {
        assertNull(BadgeText.of(0))
        assertNull(BadgeText.of(-2))
        assertEquals("1", BadgeText.of(1))
        assertEquals("99", BadgeText.of(99))
        assertEquals("99+", BadgeText.of(100))
    }

    @Test
    fun `refresh takes the server's answer and keeps the last one on a failure`() = runTest(UnconfinedTestDispatcher()) {
        var answer: HubResult<UnreadCounts> = HubResult.Ok(UnreadCounts(2, 1))
        var revoked = 0
        val store = UnreadCountsStore(this, { answer }, { TEST_SESSION }, { revoked++ })
        store.refresh()
        assertEquals(UnreadCounts(2, 1), store.counts.value)

        answer = HubResult.Failed(HubError.NoNetwork)
        store.refresh()
        assertEquals(UnreadCounts(2, 1), store.counts.value)

        answer = HubResult.Failed(HubError.SessionRevoked)
        store.refresh()
        assertEquals(1, revoked)
    }

    @Test
    fun `signed out the badges are cleared and nothing is asked`() = runTest(UnconfinedTestDispatcher()) {
        var session: AppSession? = TEST_SESSION
        var asked = 0
        val store = UnreadCountsStore(this, { asked++; HubResult.Ok(UnreadCounts(4, 2)) }, { session }, {})
        store.refresh()
        assertEquals(UnreadCounts(4, 2), store.counts.value)

        session = null
        store.refresh()
        assertEquals(UnreadCounts.NONE, store.counts.value)
        assertEquals(1, asked)
    }

    @Test
    fun `an answer for a session that has since changed is dropped`() = runTest(UnconfinedTestDispatcher()) {
        var session: AppSession? = TEST_SESSION
        val store = UnreadCountsStore(this, {
            session = TEST_SESSION.copy(deviceId = "dev-2")
            HubResult.Ok(UnreadCounts(9, 9))
        }, { session }, {})
        store.refresh()
        assertTrue(store.counts.value == UnreadCounts.NONE)
    }
}
