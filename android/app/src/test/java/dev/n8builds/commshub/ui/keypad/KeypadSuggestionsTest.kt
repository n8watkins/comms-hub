package dev.n8builds.commshub.ui.keypad

import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class KeypadSuggestionsTest {

    private fun call(name: String?, from: String?, kind: CallKind = CallKind.HUMAN, spam: Boolean = false) = CallItem(
        id = "c-$from", from = from, name = name, kind = kind, startedAt = "2026-12-10T10:00:00Z", durationSecs = null,
        audio = AudioStatus.NONE, gist = null, isSpam = spam, seen = true,
    )

    private val recent = listOf(
        call("Alex Example", "+15555550101"),
        call(null, "+15555550102"),
        call("Alex Example", "+15555550101", CallKind.MISSED),
        call("Blake Sample", "+15555550103", CallKind.OUTGOING),
        call("Spam Likely", "+15555550104", spam = true),
        call("Blocked Person", "+15555550105", CallKind.BLOCKED),
        call("+15555550106", "+15555550106"),
        call("Casey Placeholder", "+15555550107"),
        call("Dana Demo", "+15555550108"),
    )

    @Test
    fun `offers up to three named people, newest first, one per number`() {
        val picks = KeypadSuggestions.from(recent, "")
        assertEquals(listOf("Alex Example", "Blake Sample", "Casey Placeholder"), picks.map { it.name })
        assertEquals("+15555550101", picks[0].number)
    }

    @Test
    fun `leaves out unknown callers, numbers shown as names, spam and blocked numbers`() {
        val picks = KeypadSuggestions.from(recent, "", max = 10).map { it.number }
        assertEquals(listOf("+15555550101", "+15555550103", "+15555550107", "+15555550108"), picks)
    }

    @Test
    fun `typed digits narrow the suggestions to numbers that contain them`() {
        assertEquals(listOf("Casey Placeholder"), KeypadSuggestions.from(recent, "0107").map { it.name })
        assertTrue(KeypadSuggestions.from(recent, "999").isEmpty())
    }

    @Test
    fun `a call with a withheld number or no history gives nothing`() {
        assertTrue(KeypadSuggestions.from(listOf(call("Alex Example", null)), "").isEmpty())
        assertTrue(KeypadSuggestions.from(emptyList(), "").isEmpty())
    }

    @Test
    fun `the chip shows the first name`() {
        assertEquals("Alex", KeypadSuggestion("Alex Example", "+15555550101").label)
        assertEquals("Prince", KeypadSuggestion("Prince", "+15555550101").label)
    }
}
