package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.NewContact
import dev.n8builds.commshub.data.SaveContactApi
import dev.n8builds.commshub.data.SavedContact
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SaveContactControllerTest {

    private class FakeApi : SaveContactApi {
        val sent = mutableListOf<NewContact>()
        var next: HubResult<SavedContact> = HubResult.Ok(SavedContact("Alex Example", null, true))
        var gate: CompletableDeferred<Unit>? = null
        override suspend fun save(session: AppSession, contact: NewContact): HubResult<SavedContact> {
            sent += contact
            gate?.await()
            return next
        }
    }

    private val api = FakeApi()
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun controller(name: String = "  Alex   Example ", company: String = "") =
        SaveContactController(CoroutineScope(Dispatchers.Unconfined + job), api, { session }, { revoked++ }, "+15555550123", name, company)

    @Test
    fun `sends the trimmed name and number and shows saved only after the server answered`() {
        api.gate = CompletableDeferred()
        val c = controller(company = " Example Co ")
        c.save()
        assertEquals(listOf(NewContact("Alex Example", "+15555550123", "Example Co")), api.sent)
        assertTrue(c.state.value.busy)
        assertNull(c.state.value.saved)
        api.gate!!.complete(Unit)
        assertEquals(SavedContact("Alex Example", null, true), c.state.value.saved)
        assertTrue(!c.state.value.busy)
    }

    @Test
    fun `a second tap while saving and a tap after saving send nothing`() {
        api.gate = CompletableDeferred()
        val c = controller()
        c.save()
        c.save()
        assertEquals(1, api.sent.size)
        api.gate!!.complete(Unit)
        c.save()
        assertEquals(1, api.sent.size)
    }

    @Test
    fun `an empty or too long name sends nothing`() {
        controller(name = "   ").save()
        controller(name = "x".repeat(101)).save()
        controller(company = "c".repeat(101)).save()
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `a refusal keeps the sheet unsaved with the reason, and the next try clears it`() {
        api.next = HubResult.Failed(HubError.Refused("needs_contacts_write", "x"))
        val c = controller()
        c.save()
        assertNull(c.state.value.saved)
        assertEquals(HubError.Refused("needs_contacts_write", "x"), c.state.value.error)
        api.next = HubResult.Ok(SavedContact("Alex Example", null, true))
        c.save()
        assertNull(c.state.value.error)
        assertEquals("Alex Example", c.state.value.saved?.name)
    }

    @Test
    fun `a revoked session signs out and no session sends nothing`() {
        api.next = HubResult.Failed(HubError.SessionRevoked)
        controller().save()
        assertEquals(1, revoked)
        session = null
        controller().save()
        assertEquals(1, api.sent.size)
    }

    @Test
    fun `typing is capped just over the limit so a hint can show`() {
        val c = controller()
        c.setName("y".repeat(500))
        assertEquals(MAX_CONTACT_TEXT + 1, c.state.value.name.length)
        assertEquals(FormProblem.NAME_TOO_LONG, SaveContactForm.problem(c.state.value.name, ""))
    }

    @Test
    fun `failures are worded by what the server said`() {
        assertEquals(SaveProblem.NEEDS_WRITE, SaveContactText.problem(HubError.Refused("needs_contacts_write", "")))
        assertEquals(SaveProblem.NOT_CONNECTED, SaveContactText.problem(HubError.Refused("google_not_connected", "")))
        assertEquals(SaveProblem.GOOGLE_REFUSED, SaveContactText.problem(HubError.Refused("google_refused", "")))
        assertEquals(SaveProblem.OTHER, SaveContactText.problem(HubError.Refused("bad_name", "")))
        assertEquals(SaveProblem.OFFLINE, SaveContactText.problem(HubError.NoNetwork))
        assertEquals(SaveProblem.UNREACHABLE, SaveContactText.problem(HubError.Unreachable))
    }
}
