package dev.n8builds.commshub.ui.settings

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.DataStorageApi
import dev.n8builds.commshub.data.PersonDeletion
import dev.n8builds.commshub.data.RetentionPeriod
import dev.n8builds.commshub.data.RetentionPeriod.DAYS_30
import dev.n8builds.commshub.data.RetentionPeriod.DAYS_90
import dev.n8builds.commshub.data.RetentionPeriod.FOREVER
import dev.n8builds.commshub.data.RetentionPeriod.YEAR_1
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DataStorageControllerTest {

    private class FakeApi : DataStorageApi {
        var retention: HubResult<RetentionSettings> = HubResult.Ok(RetentionSettings(FOREVER, FOREVER, chosen = false))
        var storage: HubResult<StorageUse> = HubResult.Ok(StorageUse(524288, 20971520, false, 48, 12, 50331648, 30, "2026-11-30T18:00:00Z"))
        var preview: HubResult<RetentionPreview> = HubResult.Ok(RetentionPreview(0, 0, 0))
        var saveFails: HubError? = null
        val previews = mutableListOf<Pair<RetentionPeriod, RetentionPeriod>>()
        val saves = mutableListOf<Pair<RetentionPeriod, RetentionPeriod>>()

        override suspend fun retention(session: AppSession) = retention
        override suspend fun storage(session: AppSession) = storage
        override suspend fun preview(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionPreview> {
            previews += recordings to transcripts
            return preview
        }
        override suspend fun saveRetention(session: AppSession, recordings: RetentionPeriod, transcripts: RetentionPeriod): HubResult<RetentionSettings> {
            saves += recordings to transcripts
            saveFails?.let { return HubResult.Failed(it) }
            return HubResult.Ok(RetentionSettings(recordings, transcripts, chosen = true))
        }
        override suspend fun deletePerson(session: AppSession, number: String): HubResult<PersonDeletion> = error("not here")
    }

    private val api = FakeApi()
    private var revoked = 0
    private var unavailable = 0
    private fun controller() = DataStorageController(CoroutineScope(Dispatchers.Unconfined + Job()), api, { TEST_SESSION }, { revoked++ }, { unavailable++ })

    private fun loaded() = controller().also { it.load() }

    @Test
    fun `loads the periods and the space used`() {
        val c = loaded()
        assertFalse(c.state.value.loading)
        assertEquals(RetentionSettings(FOREVER, FOREVER, chosen = false), c.state.value.retention)
        assertEquals(12, c.state.value.storage?.recordings)
        assertNull(c.state.value.error)
    }

    @Test
    fun `a pick that deletes nothing is saved at once`() {
        val c = loaded()
        c.choose(RetentionKind.RECORDINGS)
        assertEquals(RetentionKind.RECORDINGS, c.state.value.choosing)
        c.pick(DAYS_90)
        assertEquals(listOf(DAYS_90 to FOREVER), api.previews)
        assertEquals(listOf(DAYS_90 to FOREVER), api.saves)
        assertEquals(RetentionSettings(DAYS_90, FOREVER, chosen = true), c.state.value.retention)
        assertNull(c.state.value.choosing)
        assertNull(c.state.value.confirm)
    }

    @Test
    fun `a pick that deletes something waits for the owner and saves only on confirm`() {
        api.preview = HubResult.Ok(RetentionPreview(14, 2048, 3))
        val c = loaded()
        c.choose(RetentionKind.TRANSCRIPTS)
        c.pick(DAYS_30)
        assertEquals(RetentionChange(FOREVER, DAYS_30, RetentionPreview(14, 2048, 3)), c.state.value.confirm)
        assertTrue(api.saves.isEmpty())
        c.confirm()
        assertEquals(listOf(FOREVER to DAYS_30), api.saves)
        assertNull(c.state.value.confirm)
        assertFalse(c.state.value.working)
    }

    @Test
    fun `cancelling the question saves nothing`() {
        api.preview = HubResult.Ok(RetentionPreview(1, 0, 0))
        val c = loaded()
        c.applyRecommended()
        assertEquals(listOf(DAYS_90 to YEAR_1), api.previews)
        c.cancelConfirm()
        assertNull(c.state.value.confirm)
        assertTrue(api.saves.isEmpty())
        assertFalse(c.state.value.retention!!.chosen)
    }

    @Test
    fun `a failed preview saves nothing and says why`() {
        api.preview = HubResult.Failed(HubError.Unreachable)
        val c = loaded()
        c.applyRecommended()
        assertTrue(api.saves.isEmpty())
        assertEquals(HubError.Unreachable, c.state.value.error)
        assertFalse(c.state.value.working)
    }

    @Test
    fun `a failed save keeps the old periods`() {
        api.saveFails = HubError.NoNetwork
        val c = loaded()
        c.applyRecommended()
        assertEquals(HubError.NoNetwork, c.state.value.error)
        assertEquals(RetentionSettings(FOREVER, FOREVER, chosen = false), c.state.value.retention)
    }

    @Test
    fun `an older server without the routes hides the screen without an error`() {
        api.retention = HubResult.Failed(HubError.Refused("http_404", "Not found"))
        api.storage = HubResult.Failed(HubError.Refused("not_found", "Not found"))
        val c = loaded()
        assertEquals(1, unavailable)
        assertNull(c.state.value.error)
    }

    @Test
    fun `a revoked session signs out`() {
        api.retention = HubResult.Failed(HubError.SessionRevoked)
        loaded()
        assertEquals(1, revoked)
    }

    @Test
    fun `a failed refresh keeps what is on screen`() {
        val c = loaded()
        api.storage = HubResult.Failed(HubError.Unreachable)
        c.load()
        assertEquals(12, c.state.value.storage?.recordings)
        assertEquals(HubError.Unreachable, c.state.value.error)
    }

    @Test
    fun `nothing opens before the periods are known`() {
        val c = controller()
        c.choose(RetentionKind.RECORDINGS)
        assertNull(c.state.value.choosing)
        c.applyRecommended()
        assertTrue(api.previews.isEmpty())
    }

    @Test
    fun `attention follows the server`() {
        api.storage = HubResult.Ok(StorageUse(16_000_000, 20971520, true, 1, 0, 0, 0, null))
        assertTrue(loaded().state.value.attention)
    }
}
