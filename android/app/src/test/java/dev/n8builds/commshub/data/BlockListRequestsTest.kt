package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BlockListRequestsTest {

    @Test
    fun `the block body is a JSON object with the number`() {
        assertEquals("""{"number":"+15555550101"}""", BlockListRequests.blockBody("+15555550101"))
    }

    @Test
    fun `the plus sign is escaped in the unblock path`() {
        assertEquals("/api/blocked/%2B15555550101", BlockListRequests.unblockPath("+15555550101"))
    }

    @Test
    fun `unblocking a number that was not blocked is done, and other failures stay failures`() {
        assertTrue(BlockListRequests.unblockResult(HubResult.Failed(HubError.Refused("not_found", "x"))) is HubResult.Ok)
        val offline = HubResult.Failed(HubError.NoNetwork)
        assertEquals(offline, BlockListRequests.unblockResult(offline))
        val other = HubResult.Failed(HubError.Refused("bad_number", "x"))
        assertEquals(other, BlockListRequests.unblockResult(other))
    }
}
