package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.ContactDetail
import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.data.ContactPage
import dev.n8builds.commshub.data.ContactsApi
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContactsLoaderTest {

    private class FakeApi : ContactsApi {
        val queries = mutableListOf<String>()
        val answers = ArrayDeque<CompletableDeferred<HubResult<ContactPage>>>()

        override suspend fun list(session: AppSession, query: String): HubResult<ContactPage> {
            queries += query
            return answers.removeFirst().await()
        }

        override suspend fun detail(session: AppSession, id: String): HubResult<ContactDetail> = error("not used")
    }

    private fun contact(id: String) = ContactItem(id, "Name $id", null, false, listOf("+15555550101"))
    private fun answer(vararg ids: String, total: Int = ids.size) =
        CompletableDeferred<HubResult<ContactPage>>(HubResult.Ok(ContactPage(ids.map(::contact), total)))

    private val api = FakeApi()
    private var revoked = 0
    private val job = Job()
    private fun loader() = ContactsLoader(CoroutineScope(Dispatchers.Unconfined + job), api, { TEST_SESSION }, { revoked++ })

    @Test
    fun `the first search loads the list`() {
        api.answers += answer("a", "b", total = 9)
        val loader = loader()
        loader.search("")
        val state = loader.state.value
        assertEquals(listOf("a", "b"), state.contacts.map { it.id })
        assertEquals(9, state.total)
        assertTrue(state.loadedOnce)
        assertEquals(ContactListMode.Content, ContactListReducer.mode(state))
    }

    @Test
    fun `a slow answer to an old search never replaces the newer one`() {
        val slow = CompletableDeferred<HubResult<ContactPage>>()
        api.answers += slow
        api.answers += answer("new")
        val loader = loader()
        loader.search("a")
        loader.search("ab")
        slow.complete(HubResult.Ok(ContactPage(listOf(contact("old")), 1)))
        assertEquals(listOf("a", "ab"), api.queries)
        assertEquals(listOf("new"), loader.state.value.contacts.map { it.id })
        assertEquals("ab", loader.state.value.query)
    }

    @Test
    fun `an empty answer is empty without a search and no match with one`() {
        api.answers += answer()
        val loader = loader()
        loader.search("")
        assertEquals(ContactListMode.Empty, ContactListReducer.mode(loader.state.value))
        api.answers += answer()
        loader.search("zzz")
        assertEquals(ContactListMode.NoMatch, ContactListReducer.mode(loader.state.value))
    }

    @Test
    fun `a failure shows the failure instead of an old list, and a revoked session signs out`() {
        api.answers += answer("a")
        val loader = loader()
        loader.search("")
        api.answers += CompletableDeferred(HubResult.Failed(HubError.SessionRevoked))
        loader.refresh()
        assertEquals(ContactListMode.Failed(HubError.SessionRevoked), ContactListReducer.mode(loader.state.value))
        assertEquals(1, revoked)
    }

    @Test
    fun `nothing has loaded yet shows loading`() {
        assertEquals(ContactListMode.Loading, ContactListReducer.mode(ContactListState()))
    }
}
