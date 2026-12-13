package dev.n8builds.commshub.ui.settings

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The search list itself: every row is in it once, and the words people type find the right rows. */
@RunWith(RobolectricTestRunner::class)
class SettingsIndexTest {

    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun search(query: String, shown: (SettingKey) -> Boolean = { true }) =
        SettingsIndex.search(query, context::getString, shown).map { it.key }

    @Test
    fun `every key is in the index exactly once`() {
        assertEquals(SettingKey.entries.toList(), SettingsIndex.items.map { it.key })
    }

    @Test
    fun `every category has at least one item and every item has keywords`() {
        SettingsCategory.entries.forEach { assertTrue("$it has no items", SettingsIndex.of(it).isNotEmpty()) }
        SettingsIndex.items.forEach { item ->
            assertTrue("${item.key} has no keywords", item.keywords.isNotEmpty())
            assertTrue(item.keywords.all { it == it.lowercase() })
            assertTrue(context.getString(item.title).isNotBlank())
            assertTrue(context.getString(item.body).isNotBlank())
        }
    }

    @Test
    fun `the words the owner types find their rows`() {
        assertEquals(SettingKey.RINGTONE, search("ringtone").first())
        assertTrue(SettingKey.HOURS_WEEK in search("quiet"))
        assertTrue(SettingKey.HOURS_TAKE_ALL in search("quiet"))
        assertEquals(SettingKey.HOURS_WEEK, search("schedule").first())
        assertEquals(SettingKey.HOURS_WEEK, search("add schedule").first())
        assertTrue(SettingKey.HOURS_WEEK in search("hours"))
        assertTrue(SettingKey.HOURS_WEEK in search("midnight"))
        assertEquals(SettingKey.BLOCKED_NUMBERS, search("block").first())
        assertEquals(SettingKey.VERSION, search("version").first())
        assertEquals(SettingKey.SIGN_OUT, search("sign out").first())
        assertEquals(SettingKey.BATTERY, search("battery").first())
        assertEquals(SettingKey.VERSION, search("update").first())
        assertEquals(SettingKey.MICROPHONE, search("mic").first())
        assertEquals(SettingKey.TEST_RING, search("test ring").first())
        assertEquals(SettingKey.CALLER_ID, search("caller").first())
    }

    @Test
    fun `case and punctuation do not matter`() {
        assertEquals(search("ringtone"), search("  RINGTONE "))
        assertEquals(search("full screen"), search("Full-screen"))
        assertTrue(SettingKey.FULL_SCREEN in search("full-screen"))
    }

    @Test
    fun `a word matches the start of a word only`() {
        // "during a call" in the Microphone line must not match "ring".
        assertFalse(SettingKey.MICROPHONE in search("ring"))
        assertTrue(SettingKey.RINGTONE in search("ringt"))
    }

    @Test
    fun `every word must match`() {
        assertTrue(search("battery ringtone").isEmpty())
    }

    @Test
    fun `a blank query and nonsense match nothing`() {
        assertTrue(search("").isEmpty())
        assertTrue(search("   ").isEmpty())
        assertTrue(search("xyzzy").isEmpty())
    }

    @Test
    fun `rows this phone does not show are left out`() {
        val state = SettingsFixtures.allGood.copy(requirements = SettingsFixtures.allAllowed.filterNot { it.requirement.name == "FULL_SCREEN" })
        assertFalse(SettingKey.FULL_SCREEN in search("full screen", state::shows))
        assertFalse(SettingKey.PUSH in search("push", state::shows))
        assertTrue(SettingKey.PUSH in search("push", SettingsFixtures.everyRow::shows))
    }

    @Test
    fun `titles that start with the query come first`() {
        // "Ringtone" starts with "ring"; "When calls ring you" and "Test ring" contain it; the rest match on other words.
        val ring = search("ring")
        assertEquals(SettingKey.RINGTONE, ring[0])
        assertEquals(setOf(SettingKey.HOURS_WEEK, SettingKey.TEST_RING), ring.subList(1, 3).toSet())
    }
}
