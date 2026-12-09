package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallListCacheTest {

    private val cipher = FakeCipher()
    private val store = MemoryStore()
    private val cache = CallListCache(cipher, store)

    private fun call(id: String) = CallItem(
        id = id, from = "+15555550100", name = "Test Contact", kind = CallKind.VOICEMAIL,
        startedAt = "2026-01-02T15:04:05Z", durationSecs = 12, audio = AudioStatus.READY, gist = "g", isSpam = false, seen = false,
    )

    @Test
    fun `saves and loads the list for the same session`() {
        cache.save("dev-1", listOf(call("a"), call("b")))
        assertEquals(listOf(call("a"), call("b")), cache.load("dev-1"))
    }

    @Test
    fun `what is stored is encrypted`() {
        cache.save("dev-1", listOf(call("a")))
        val stored = store.values.values.single()
        assertFalse(stored.contains("Test Contact"))
        assertFalse(stored.contains("5555550100"))
    }

    @Test
    fun `another session sees nothing and the copy is deleted`() {
        cache.save("dev-1", listOf(call("a")))
        assertNull(cache.load("dev-2"))
        assertTrue(store.values.isEmpty())
    }

    @Test
    fun `an unreadable copy is deleted`() {
        cache.save("dev-1", listOf(call("a")))
        cipher.failDecrypt = true
        assertNull(cache.load("dev-1"))
        assertTrue(store.values.isEmpty())
    }

    @Test
    fun `clear forgets the list`() {
        cache.save("dev-1", listOf(call("a")))
        cache.clear()
        assertNull(cache.load("dev-1"))
    }

    @Test
    fun `keeps at most one hundred calls`() {
        cache.save("dev-1", (1..150).map { call("c$it") })
        assertEquals(100, cache.load("dev-1")!!.size)
    }
}
