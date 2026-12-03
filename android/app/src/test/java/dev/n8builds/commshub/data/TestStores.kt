package dev.n8builds.commshub.data

import java.security.GeneralSecurityException

/** Reversible stand-in for the Keystore cipher, with a recognizable header. */
class FakeCipher : SecretCipher {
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

class MemoryStore : KeyValueStore {
    val values = mutableMapOf<String, String>()
    override fun getString(key: String) = values[key]
    override fun putString(key: String, value: String) {
        values[key] = value
    }
    override fun remove(key: String) {
        values.remove(key)
    }
}

/** Obviously fake test values. */
val TEST_SESSION = AppSession(
    token = "chd_" + "A".repeat(43),
    deviceId = "dev-1",
    email = "owner@example.test",
    businessNumber = "+15555550100",
)
