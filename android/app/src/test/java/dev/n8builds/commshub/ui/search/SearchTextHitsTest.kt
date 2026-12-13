package dev.n8builds.commshub.ui.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Texts as search results (docs/texting-api.md, `GET /api/search`). */
class SearchTextHitsTest {

    private val textHit = """{"id":"t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e","number":"+15555550123","who":"Alex Example","when":"2026-12-13T18:04:11.000Z",
        "kind":"text","matched":"text","snippet":{"text":"Can I get a quote for the fence?","start":12,"end":17}}"""
    private val callHit = """{"id":"call-1","who":"Sam Example","when":"2026-12-12T16:30:00.000Z","kind":"receptionist","matched":"summary",
        "snippet":{"text":"Wants a quote.","start":8,"end":13}}"""

    @Test
    fun `a text hit carries its conversation's number`() {
        val page = SearchParser.page("""{"results":[$textHit,$callHit],"nextCursor":null}""")!!
        val text = page.hits.first()
        assertEquals(SearchKind.TEXT, text.kind)
        assertEquals(SearchWhere.TEXT, text.where)
        assertEquals("+15555550123", text.number)
        assertNull(page.hits[1].number)
    }

    @Test
    fun `a text hit without a usable number or id is dropped`() {
        val noNumber = textHit.replace("\"number\":\"+15555550123\",", "")
        val badId = textHit.replace("t_3f9c0a6d2b7e4f1a8c5d9e0b1a2c3d4e", "call-1")
        assertEquals(0, SearchParser.page("""{"results":[$noNumber,$badId],"nextCursor":null}""")!!.hits.size)
    }

    @Test
    fun `texts show only while texting is on`() {
        val hits = SearchParser.page("""{"results":[$textHit,$callHit],"nextCursor":null}""")!!.hits
        assertEquals(2, SearchVisibility.visible(hits, texting = true).size)
        assertEquals(listOf(SearchKind.RECEPTIONIST), SearchVisibility.visible(hits, texting = false).map { it.kind })
    }
}
