package dev.n8builds.commshub.data

import com.google.gson.Gson
import com.google.gson.JsonParseException
import java.util.Base64

/**
 * The Telnyx telephony credential and the caller-ID number, as typed at sign-in.
 */
data class Credentials(
    val sipUsername: String,
    val sipPassword: String,
    /** The business number in E.164, shown to the people this phone calls. */
    val callerIdNumber: String,
) {
    /** Keeps the password out of logs, crash reports and debugger tooltips. */
    override fun toString(): String =
        "Credentials(sipUsername=$sipUsername, sipPassword=<redacted>, callerIdNumber=$callerIdNumber)"
}

/** Encrypts and decrypts small secrets. The Android implementation uses the Keystore. */
interface SecretCipher {
    fun encrypt(plaintext: ByteArray): ByteArray
    fun decrypt(ciphertext: ByteArray): ByteArray
}

/** A tiny string key-value store, so the credential logic can be tested without Android. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

/**
 * Stores [Credentials] encrypted with a [SecretCipher].
 *
 * Only ciphertext reaches the key-value store. If the ciphertext cannot be
 * decrypted (for example after the Keystore key was wiped by a device restore),
 * the stored value is deleted and the app asks the user to sign in again,
 * rather than crashing on every start.
 */
class CredentialStore(
    private val cipher: SecretCipher,
    private val store: KeyValueStore,
) {
    private val gson = Gson()

    /** Decrypted once per process; every later read comes from memory. */
    @Volatile
    private var cached: Credentials? = null

    fun load(): Credentials? {
        cached?.let { return it }
        return decrypt().also { cached = it }
    }

    private fun decrypt(): Credentials? {
        val encoded = store.getString(KEY_CREDENTIALS) ?: return null
        return try {
            val plaintext = cipher.decrypt(Base64.getDecoder().decode(encoded))
            val stored = gson.fromJson(String(plaintext, Charsets.UTF_8), StoredCredentials::class.java)
            stored?.toCredentials() ?: run {
                clear()
                null
            }
        } catch (_: IllegalArgumentException) {
            clear()
            null
        } catch (_: JsonParseException) {
            clear()
            null
        } catch (_: java.security.GeneralSecurityException) {
            clear()
            null
        }
    }

    fun save(credentials: Credentials) {
        val json = gson.toJson(StoredCredentials.from(credentials))
        val ciphertext = cipher.encrypt(json.toByteArray(Charsets.UTF_8))
        store.putString(KEY_CREDENTIALS, Base64.getEncoder().encodeToString(ciphertext))
        cached = credentials
    }

    fun clear() {
        cached = null
        store.remove(KEY_CREDENTIALS)
    }

    /** The current Firebase Cloud Messaging token. Not a secret, but kept with the account. */
    var fcmToken: String?
        get() = store.getString(KEY_FCM_TOKEN)
        set(value) {
            if (value == null) store.remove(KEY_FCM_TOKEN) else store.putString(KEY_FCM_TOKEN, value)
        }

    /** The on-disk shape, versioned so a later lane can migrate it. */
    private data class StoredCredentials(
        val version: Int? = null,
        val sipUsername: String? = null,
        val sipPassword: String? = null,
        val callerIdNumber: String? = null,
    ) {
        fun toCredentials(): Credentials? {
            if (version != CURRENT_VERSION) return null
            return Credentials(
                sipUsername = sipUsername?.takeIf { it.isNotBlank() } ?: return null,
                sipPassword = sipPassword?.takeIf { it.isNotEmpty() } ?: return null,
                callerIdNumber = callerIdNumber?.takeIf { it.isNotBlank() } ?: return null,
            )
        }

        override fun toString(): String = "StoredCredentials(version=$version)"

        companion object {
            const val CURRENT_VERSION = 1

            fun from(c: Credentials) = StoredCredentials(
                version = CURRENT_VERSION,
                sipUsername = c.sipUsername,
                sipPassword = c.sipPassword,
                callerIdNumber = c.callerIdNumber,
            )
        }
    }

    private companion object {
        const val KEY_CREDENTIALS = "credentials.v1"
        const val KEY_FCM_TOKEN = "fcm_token"
    }
}
