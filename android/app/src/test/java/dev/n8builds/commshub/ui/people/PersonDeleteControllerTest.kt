package dev.n8builds.commshub.ui.people

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.DataStorageApi
import dev.n8builds.commshub.data.PersonDeletion
import dev.n8builds.commshub.data.RetentionPeriod
import dev.n8builds.commshub.data.RetentionPreview
import dev.n8builds.commshub.data.RetentionSettings
import dev.n8builds.commshub.data.StorageUse
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PersonDeleteControllerTest {

    private class FakeApi(val answers: MutableList<HubResult<PersonDeletion>>) : DataStorageApi {
        val asked = mutableListOf<String>()
        override suspend fun deletePerson(session: AppSession, number: String): HubResult<PersonDeletion> {
            asked += number
            return answers.removeAt(0)
        }
        override suspend fun retention(session: AppSession): HubResult<RetentionSettings> = error("not here")
        override suspend fun saveRetention(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionSettings> = error("not here")
        override suspend fun preview(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionPreview> = error("not here")
        override suspend fun storage(session: AppSession): HubResult<StorageUse> = error("not here")
    }

    private val number = "+15555550101"
    private var deleted = 0
    private var revoked = 0
    private fun controller(api: FakeApi) =
        PersonDeleteController(CoroutineScope(Dispatchers.Unconfined + Job()), api, number, { TEST_SESSION }, { revoked++ }, { deleted++ })

    private fun batch(calls: Int, done: Boolean, kept: Int = 0) = HubResult.Ok(PersonDeletion(calls, calls / 2, calls, 0, 0, kept, done))

    @Test
    fun `nothing is sent before both questions are answered`() {
        val api = FakeApi(mutableListOf(batch(4, true)))
        val c = controller(api)
        c.delete()
        c.start()
        assertEquals(DeleteStep.ASK, c.state.value.step)
        c.delete()
        assertTrue(api.asked.isEmpty())
        c.next()
        assertEquals(DeleteStep.CONFIRM, c.state.value.step)
        c.delete()
        assertEquals(listOf(number), api.asked)
        assertEquals(DeleteStep.DONE, c.state.value.step)
        assertEquals(1, deleted)
    }

    @Test
    fun `cancel at either question sends nothing`() {
        val api = FakeApi(mutableListOf())
        val c = controller(api)
        c.start()
        c.cancel()
        assertEquals(DeleteStep.IDLE, c.state.value.step)
        c.start()
        c.next()
        c.cancel()
        assertEquals(DeleteStep.IDLE, c.state.value.step)
        assertTrue(api.asked.isEmpty())
    }

    @Test
    fun `asks again until the server is done and sums what it removed`() {
        val api = FakeApi(mutableListOf(batch(500, false), batch(500, false, kept = 1), batch(20, true, kept = 1)))
        val c = controller(api)
        c.start(); c.next(); c.delete()
        assertEquals(3, api.asked.size)
        val removed = c.state.value.removed!!
        assertEquals(1020, removed.calls)
        assertEquals(1, removed.upcomingMeetingsKept)
        assertTrue(removed.done)
        assertNull(c.state.value.error)
    }

    @Test
    fun `a failure part way keeps what was removed and says why`() {
        val api = FakeApi(mutableListOf(batch(500, false), HubResult.Failed(HubError.Refused("storage_failed", "Some audio could not be deleted."))))
        val c = controller(api)
        c.start(); c.next(); c.delete()
        assertEquals(500, c.state.value.removed!!.calls)
        assertEquals(HubError.Refused("storage_failed", "Some audio could not be deleted."), c.state.value.error)
        assertEquals(1, deleted)
    }

    @Test
    fun `a failure before anything was removed does not reload the thread`() {
        val api = FakeApi(mutableListOf(HubResult.Failed(HubError.SessionRevoked)))
        val c = controller(api)
        c.start(); c.next(); c.delete()
        assertNull(c.state.value.removed)
        assertEquals(0, deleted)
        assertEquals(1, revoked)
    }
}
