package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The hiding rules: what the server says decides whether texting and the person history show at all. */
class ServerFeaturesTest {

    @Test
    fun `texting on and off, with the person history either way`() {
        assertEquals(ServerFeatures(texting = true, history = true), StatusParser.features("""{"status":{"calling":true,"texting":true}}"""))
        assertEquals(ServerFeatures(texting = false, history = true), StatusParser.features("""{"status":{"texting":false}}"""))
    }

    @Test
    fun `a server without the texting field has neither`() {
        // The live Worker before the texting release: no field, so no texting and no person history.
        assertEquals(ServerFeatures.NONE, StatusParser.features("""{"status":{"calling":true}}"""))
        assertEquals(ServerFeatures.NONE, StatusParser.features("""{"status":{"texting":"yes"}}"""))
    }

    @Test
    fun `another shape is no answer`() {
        assertNull(StatusParser.features("""{"texting":true}"""))
        assertNull(StatusParser.features(null))
    }

    private var answer: HubResult<ServerFeatures> = HubResult.Ok(ServerFeatures(texting = true, history = true))
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val prefs = MemoryStore()

    private fun store(scope: kotlinx.coroutines.CoroutineScope) =
        ServerFeaturesStore(scope, { answer }, { session }, { revoked++ }, prefs)

    @Test
    fun `nothing shows before the first answer`() = runTest {
        assertEquals(ServerFeatures.NONE, store(this).features.value)
    }

    @Test
    fun `the answer is kept, and read back at the next start`() = runTest {
        val first = store(this)
        assertEquals(ServerFeatures(texting = true, history = true), first.refreshNow())
        assertEquals(ServerFeatures(texting = true, history = true), store(this).features.value)
    }

    @Test
    fun `a failed request keeps the last answer`() = runTest {
        val features = store(this)
        features.refreshNow()
        answer = HubResult.Failed(HubError.Unreachable)
        assertEquals(ServerFeatures(texting = true, history = true), features.refreshNow())
        assertEquals(0, revoked)
    }

    @Test
    fun `a revoked session signs out`() = runTest {
        answer = HubResult.Failed(HubError.SessionRevoked)
        store(this).refreshNow()
        assertEquals(1, revoked)
    }

    @Test
    fun `texting_off from any route hides texting at once, the history stays`() = runTest {
        val features = store(this)
        features.refreshNow()
        features.textingSwitchedOff()
        assertEquals(ServerFeatures(texting = false, history = true), features.features.value)
        assertEquals(ServerFeatures(texting = false, history = true), store(this).features.value)
    }

    @Test
    fun `a 404 from the history hides the history`() = runTest {
        val features = store(this)
        features.refreshNow()
        features.historyMissing()
        assertEquals(false, features.features.value.history)
    }

    @Test
    fun `data controls show only when the server says so`() {
        assertEquals(
            ServerFeatures(texting = false, history = true, dataControls = true),
            StatusParser.features("""{"status":{"texting":false,"dataControls":true}}"""),
        )
        // A Worker before retention: no field, so no Data and storage and no person delete.
        assertEquals(false, StatusParser.features("""{"status":{"texting":true}}""")!!.dataControls)
        assertEquals(false, StatusParser.features("""{"status":{"texting":true,"dataControls":"yes"}}""")!!.dataControls)
    }

    @Test
    fun `data controls are kept across starts, and a 404 hides them`() = runTest {
        answer = HubResult.Ok(ServerFeatures(texting = true, history = true, dataControls = true))
        val features = store(this)
        features.refreshNow()
        assertEquals(true, store(this).features.value.dataControls)
        features.dataControlsMissing()
        assertEquals(ServerFeatures(texting = true, history = true), store(this).features.value)
    }

    @Test
    fun `the two flags an older app kept still read, with data controls off`() = runTest {
        prefs.putString("server_features", "11")
        assertEquals(ServerFeatures(texting = true, history = true), store(this).features.value)
    }

    @Test
    fun `signed out, nothing is offered and nothing is asked`() = runTest {
        val features = store(this)
        features.refreshNow()
        session = null
        assertEquals(ServerFeatures.NONE, features.refreshNow())
        features.clear()
        assertEquals(ServerFeatures.NONE, store(this).features.value)
    }

    @Test
    fun `an answer for a session that changed meanwhile is not kept`() = runTest {
        val features = ServerFeaturesStore(this, {
            session = TEST_SESSION.copy(deviceId = "dev-2")
            answer
        }, { session }, { revoked++ }, prefs)
        assertEquals(ServerFeatures.NONE, features.refreshNow())
    }
}
