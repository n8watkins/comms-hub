package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class SessionStoreTest {

    private val session = TEST_SESSION

    @Test
    fun `round trip`() {
        val kv = MemoryStore()
        SessionStore(FakeCipher(), kv).save(session)
        // A fresh instance reads from storage, not from the in-memory cache.
        assertEquals(session, SessionStore(FakeCipher(), kv).load())
    }

    @Test
    fun `only ciphertext reaches storage`() {
        val kv = MemoryStore()
        val store = SessionStore(FakeCipher(), kv)
        store.save(session)
        store.saveCallingToken(CallingToken("aaa.telnyx-login.ccc", 1_000L))
        val stored = kv.values.values.joinToString()
        assertFalse(stored.contains("chd_"))
        assertFalse(stored.contains("telnyx-login"))
        val decoded = kv.values.values.joinToString { String(Base64.getDecoder().decode(it), Charsets.ISO_8859_1) }
        assertFalse(decoded.contains("chd_"))
    }

    @Test
    fun `nothing stored loads as null`() {
        assertNull(SessionStore(FakeCipher(), MemoryStore()).load())
        assertNull(SessionStore(FakeCipher(), MemoryStore()).loadCallingToken())
    }

    @Test
    fun `undecryptable value is deleted and loads as null`() {
        val kv = MemoryStore()
        SessionStore(FakeCipher(), kv).apply {
            save(session)
            saveCallingToken(CallingToken("t", 1L))
        }
        val broken = SessionStore(FakeCipher().apply { failDecrypt = true }, kv)
        assertNull(broken.load())
        assertNull(broken.loadCallingToken())
        assertTrue(kv.values.isEmpty())
    }

    @Test
    fun `garbage in storage is deleted and loads as null`() {
        val kv = MemoryStore().apply { values["session.v2"] = "%%% not base64 %%%" }
        assertNull(SessionStore(FakeCipher(), kv).load())
        assertTrue(kv.values.isEmpty())
    }

    @Test
    fun `decrypted json of the wrong shape is deleted`() {
        val kv = MemoryStore()
        val cipher = FakeCipher()
        kv.values["session.v2"] = Base64.getEncoder().encodeToString(cipher.encrypt("""{"version":99}""".toByteArray()))
        assertNull(SessionStore(cipher, kv).load())
        assertTrue(kv.values.isEmpty())
    }

    @Test
    fun `the old SIP password is deleted on start and never read`() {
        val cipher = FakeCipher()
        val legacy = """{"version":1,"sipUsername":"u","sipPassword":"p","callerIdNumber":"+15555550100"}"""
        val kv = MemoryStore().apply { values["credentials.v1"] = Base64.getEncoder().encodeToString(cipher.encrypt(legacy.toByteArray())) }
        val store = SessionStore(cipher, kv)
        assertNull(store.load())
        assertFalse(kv.values.containsKey("credentials.v1"))
    }

    @Test
    fun `clear removes the session and its calling token but keeps the push token and a pending revoke`() {
        val kv = MemoryStore()
        val store = SessionStore(FakeCipher(), kv)
        store.save(session)
        store.saveCallingToken(CallingToken("t", 1L))
        store.pendingRevoke = session
        store.fcmToken = "token-1"
        store.clear()
        assertNull(store.load())
        assertNull(store.loadCallingToken())
        assertEquals("token-1", store.fcmToken)
        assertEquals(session, store.pendingRevoke)
        store.pendingRevoke = null
        assertNull(store.pendingRevoke)
    }

    @Test
    fun `the business number can change and be removed`() {
        val kv = MemoryStore()
        val store = SessionStore(FakeCipher(), kv)
        store.save(session)
        store.updateBusinessNumber("+15555550199")
        assertEquals("+15555550199", SessionStore(FakeCipher(), kv).load()?.businessNumber)
        store.updateBusinessNumber(null)
        assertNull(SessionStore(FakeCipher(), kv).load()?.businessNumber)
    }

    @Test
    fun `tokens never appear in toString`() {
        assertFalse(session.toString().contains("chd_"))
        assertTrue(session.toString().contains("dev-1"))
        assertFalse(CallingToken("secret-login", 5L).toString().contains("secret-login"))
    }
}
