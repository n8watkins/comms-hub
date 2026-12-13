package dev.n8builds.commshub.ui.search

/** The typed text as the search uses it. Pure, so it is unit tested. */
object SearchQuery {
    const val MIN_CHARS = 2
    const val MAX_CHARS = 100

    /** Trimmed, with runs of spaces and line breaks folded to one space, and cut to [MAX_CHARS] characters. */
    fun normalize(raw: String): String {
        val folded = raw.trim().replace(WHITESPACE, " ")
        val points = folded.codePointCount(0, folded.length)
        return if (points <= MAX_CHARS) folded else folded.substring(0, folded.offsetByCodePoints(0, MAX_CHARS)).trimEnd()
    }

    /** True when [normalized] is long enough to ask the server. */
    fun searchable(normalized: String): Boolean = normalized.codePointCount(0, normalized.length) >= MIN_CHARS

    private val WHITESPACE = Regex("\\s+")
}

/** A snippet cut into the text before the match, the match, and the text after it. */
data class SnippetParts(val before: String, val match: String, val after: String)

object SnippetText {
    /** Splits at the matched range; a range that is outside the text or reversed is clamped, never thrown on. */
    fun parts(snippet: SearchSnippet): SnippetParts {
        val text = snippet.text
        val start = snippet.start.coerceIn(0, text.length)
        val end = snippet.end.coerceIn(start, text.length)
        return SnippetParts(text.substring(0, start), text.substring(start, end), text.substring(end))
    }
}
