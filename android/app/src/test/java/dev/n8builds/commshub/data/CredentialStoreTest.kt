package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.GeneralSecurityException
import java.util.Base64

class CredentialStoreTest {

    /** Reversible stand-in for the Keystore cipher, with a recognizable header. */
    private class FakeCipher : SecretCipher {
        var failDecrypt = false
        override fun encrypt(plaintext: ByteArray) = HEADER + plaintext.map { (it.toInt() xor 0x5A).toByte() }
        override fun decrypt(ciphertext: ByteArray): ByteArray {
            if (failDecrypt) throw GeneralSecurityException("key gone")
            require(ciphertext.take(HEADER.size) == HEADER.toList())
            return ciphertext.drop(HEADER.size).map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
        }

        companion object {
            val HEADER = byteArrayOf(1, 2, 3)
        }
    }

    private class MemoryStore : KeyValueStore {
        val values = mutableMapOf<String, String>()
        override fun getString(key: String) = values[key]
        override fun putString(key: String, value: String) {
            values[key] = value
        }
        override fun remove(key: String) {
            values.remove(key)
        }
    }

    private val credentials = Credentials("gencred-abc", "s3cret-p@ss", "+15555550100")

    @Test
    fun `round trip`() {
        val kv = MemoryStore()
        CredentialStore(FakeCipher(), kv).save(credentials)
        // A fresh instance reads from storage, not from the in-memory cache.
        assertEquals(credentials, CredentialStore(FakeCipher(), kv).load())
    }

    @Test
    fun `only ciphertext reaches storage`() {
        val kv = MemoryStore()
        CredentialStore(FakeCipher(), kv).save(credentials)
        val stored = kv.values.values.joinToString()
        assertFalse(stored.contains("s3cret"))
        assertFalse(stored.contains("gencred"))
        val decoded = String(Base64.getDecoder().decode(kv.values.values.first()), Charsets.ISO_8859_1)
        assertFalse(decoded.contains("s3cret"))
    }

    @Test
    fun `nothing stored loads as null`() {
        assertNull(CredentialStore(FakeCipher(), MemoryStore()).load())
    }

    @Test
    fun `undecryptable value is deleted and loads as null`() {
        val kv = MemoryStore()
        CredentialStore(FakeCipher(), kv).save(credentials)
        val broken = FakeCipher().apply { failDecrypt = true }
        assertNull(CredentialStore(broken, kv).load())
        assertTrue(kv.values.isEmpty())
    }

    @Test
    fun `garbage in storage is deleted and loads as null`() {
        val kv = MemoryStore().apply { values["credentials.v1"] = "%%% not base64 %%%" }
        assertNull(CredentialStore(FakeCipher(), kv).load())
        assertTrue(kv.values.isEmpty())
    }

    @Test
    fun `decrypted json of the wrong shape is deleted`() {
        val kv = MemoryStore()
        val cipher = FakeCipher()
        kv.values["credentials.v1"] = Base64.getEncoder().encodeToString(cipher.encrypt("""{"version":99}""".toByteArray()))
        assertNull(CredentialStore(cipher, kv).load())
        assertTrue(kv.values.isEmpty())
    }

    @Test
    fun `clear removes the credentials but keeps the push token`() {
        val kv = MemoryStore()
        val store = CredentialStore(FakeCipher(), kv)
        store.save(credentials)
        store.fcmToken = "token-1"
        store.clear()
        assertNull(store.load())
        assertEquals("token-1", store.fcmToken)
    }

    @Test
    fun `password never appears in toString`() {
        assertFalse(credentials.toString().contains("s3cret"))
        assertTrue(credentials.toString().contains("gencred-abc"))
    }
}
