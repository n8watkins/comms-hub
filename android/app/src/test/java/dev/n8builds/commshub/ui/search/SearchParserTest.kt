package dev.n8builds.commshub.ui.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SearchParserTest {

    private val body = """
        {"results":[
          {"id":"c1","who":"Alex Example","when":"2026-03-01T10:00:00.000Z","kind":"receptionist","matched":"summary",
           "snippet":{"text":"Asked for a kitchen quote.","start":12,"end":25}},
          {"id":"c2","who":"(555) 555-0123","when":"2026-03-01T09:00:00.000Z","kind":"voicemail","matched":"number",
           "snippet":{"text":"(555) 555-0123","start":6,"end":14}},
          {"id":"c3","who":"Pat","when":"2026-02-01T09:00:00.000Z","kind":"from-the-future","matched":"somewhere-new",
           "snippet":{"text":"hello","start":0,"end":2}}
        ],"nextCursor":"abc_DEF-123"}
    """.trimIndent()

    @Test
    fun `reads results, kinds, match sources and snippets`() {
        val page = SearchParser.page(body)!!
        assertEquals(listOf("c1", "c2", "c3"), page.hits.map { it.id })
        assertEquals("abc_DEF-123", page.nextCursor)
        val first = page.hits[0]
        assertEquals("Alex Example", first.who)
        assertEquals(SearchKind.RECEPTIONIST, first.kind)
        assertEquals(SearchWhere.SUMMARY, first.where)
        assertEquals(SearchSnippet("Asked for a kitchen quote.", 12, 25), first.snippet)
        assertEquals(SearchKind.VOICEMAIL, page.hits[1].kind)
        assertEquals(SearchWhere.NUMBER, page.hits[1].where)
    }

    @Test
    fun `an unknown kind or source is kept as other, not dropped`() {
        val third = SearchParser.page(body)!!.hits[2]
        assertEquals(SearchKind.OTHER, third.kind)
        assertEquals(SearchWhere.OTHER, third.where)
    }

    @Test
    fun `a row without a usable id, time or snippet is dropped and the rest are kept`() {
        val odd = """{"results":[
          {"id":"bad id!","when":"2026-03-01T10:00:00.000Z","kind":"missed","matched":"name","snippet":{"text":"x","start":0,"end":1}},
          {"id":"c1","kind":"missed","matched":"name","snippet":{"text":"x","start":0,"end":1}},
          {"id":"c2","when":"2026-03-01T10:00:00.000Z","kind":"missed","matched":"name"},
          "text",
          {"id":"c3","when":"2026-03-01T10:00:00.000Z","kind":"missed","matched":"name","snippet":{"text":"Pat","start":0,"end":3}}
        ],"nextCursor":null}"""
        val page = SearchParser.page(odd)!!
        assertEquals(listOf("c3"), page.hits.map { it.id })
        assertNull(page.nextCursor)
    }

    @Test
    fun `an answer that is not the search shape is unreadable`() {
        assertNull(SearchParser.page(null))
        assertNull(SearchParser.page("not json"))
        assertNull(SearchParser.page("""{"calls":[]}"""))
        assertNull(SearchParser.page("[]"))
    }

    @Test
    fun `a cursor that is not url safe is ignored`() {
        assertNull(SearchParser.page("""{"results":[],"nextCursor":"a b/c"}""")!!.nextCursor)
    }

    @Test
    fun `the request path encodes the text and carries the cursor`() {
        assertEquals("/api/search?q=kitchen+quote&limit=20", SearchRequests.path("  kitchen   quote ", null))
        assertEquals("/api/search?q=50%25+%26+up&limit=20&cursor=abc_1", SearchRequests.path("50% & up", "abc_1"))
    }
}
