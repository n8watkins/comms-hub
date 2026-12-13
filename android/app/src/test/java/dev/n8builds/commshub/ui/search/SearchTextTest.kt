package dev.n8builds.commshub.ui.search

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

class SearchTextTest {

    @Test
    fun `normalize trims, folds white space and bounds the length`() {
        assertEquals("kitchen quote", SearchQuery.normalize("  kitchen \n\t quote  "))
        assertEquals(SearchQuery.MAX_CHARS, SearchQuery.normalize("x".repeat(300)).length)
        assertEquals("", SearchQuery.normalize("   "))
    }

    @Test
    fun `two characters are the least that can be searched`() {
        assertFalse(SearchQuery.searchable(""))
        assertFalse(SearchQuery.searchable("a"))
        assertTrue(SearchQuery.searchable("ab"))
        // One emoji is one character, not two.
        assertFalse(SearchQuery.searchable("😀"))
    }

    @Test
    fun `a snippet is split at the match`() {
        assertEquals(SnippetParts("Asked for a ", "kitchen quote", "."), SnippetText.parts(SearchSnippet("Asked for a kitchen quote.", 12, 25)))
        assertEquals(SnippetParts("", "Alex", " Example"), SnippetText.parts(SearchSnippet("Alex Example", 0, 4)))
    }

    @Test
    fun `an empty, reversed or out of range match never throws`() {
        assertEquals(SnippetParts("abc", "", ""), SnippetText.parts(SearchSnippet("abc", 3, 3)))
        assertEquals(SnippetParts("abc", "", ""), SnippetText.parts(SearchSnippet("abc", 50, 90)))
        assertEquals(SnippetParts("", "", "abc"), SnippetText.parts(SearchSnippet("abc", -4, -1)))
        assertEquals(SnippetParts("ab", "", "c"), SnippetText.parts(SearchSnippet("abc", 2, 1)))
        assertEquals(SnippetParts("ab", "c", ""), SnippetText.parts(SearchSnippet("abc", 2, 99)))
    }

    @Test
    fun `the when label names the day and the time`() {
        val zone = ZoneId.of("UTC")
        val now = Instant.parse("2026-03-05T12:00:00Z")
        fun plain(text: String) = text.replace(Regex("[\\u00A0\\u202F]"), " ")
        fun label(at: String) = SearchText.whenLabel(at, now, zone, Locale.US, "Today", "Yesterday")
        assertEquals("Today, 9:12 AM", label("2026-03-05T09:12:00Z")?.let(::plain))
        assertEquals("Yesterday, 6:39 PM", label("2026-03-04T18:39:00Z")?.let(::plain))
        assertTrue(label("2026-03-02T11:20:00Z")!!.startsWith("Monday, "))
        assertTrue(label("2025-12-02T11:20:00Z")!!.startsWith("Dec 2, 2025, "))
        assertNull(label("not a time"))
    }
}
