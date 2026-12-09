package dev.n8builds.commshub.data

import com.google.gson.Gson
import com.google.gson.JsonParseException
import com.google.gson.annotations.SerializedName
import java.util.Base64

/**
 * This phone's session with the Comms Hub server, from signing in with Google.
 *
 * [token] is the server's device token (`chd_...`): it lets the app ask the server for a
 * short-lived Telnyx login token, read the API, and sign out. It is not a Telnyx credential,
 * and the owner can revoke it from the Hub at any time.
 */
data class AppSession(
    val token: String,
    /** The server's id for this session, used to revoke it on sign-out. */
    val deviceId: String,
    val email: String,
    /** The business number in E.164, shown to the people this phone calls; null when the server has none. */
    val businessNumber: String?,
) {
    /** Keeps the token out of logs, crash reports and debugger tooltips. */
    override fun toString(): String =
        "AppSession(token=<redacted>, deviceId=$deviceId, email=$email, businessNumber=$businessNumber)"
}

/** A Telnyx login token from the server, valid until [expiresAtMillis]. */
data class CallingToken(val token: String, val expiresAtMillis: Long) {
    override fun toString(): String = "CallingToken(token=<redacted>, expiresAtMillis=$expiresAtMillis)"
}

/** Encrypts and decrypts small secrets. The Android implementation uses the Keystore. */
interface SecretCipher {
    fun encrypt(plaintext: ByteArray): ByteArray
    fun decrypt(ciphertext: ByteArray): ByteArray
}

/** A tiny string key-value store, so the session logic can be tested without Android. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

/**
 * Stores the [AppSession] and the current [CallingToken], each encrypted with a [SecretCipher].
 *
 * Only ciphertext reaches the key-value store. If a value cannot be decrypted (for example
 * after the Keystore key was wiped by a device restore), it is deleted and the app asks the
 * user to sign in again, rather than crashing on every start.
 *
 * The SIP username and password the first version of the app stored are deleted on first
 * use: the phone never keeps a Telnyx password any more.
 */
class SessionStore(
    private val cipher: SecretCipher,
    private val store: KeyValueStore,
) {
    private val gson = Gson()

    /** Decrypted once per process; every later read comes from memory. */
    @Volatile
    private var cached: AppSession? = null

    @Volatile
    private var cachedToken: CallingToken? = null

    init {
        store.remove(LEGACY_KEY_CREDENTIALS)
    }

    fun load(): AppSession? {
        cached?.let { return it }
        val stored = decrypt(KEY_SESSION, StoredSession::class.java)?.toSession()
        if (stored == null) store.remove(KEY_SESSION)
        return stored.also { cached = it }
    }

    fun save(session: AppSession) {
        encrypt(KEY_SESSION, StoredSession.from(session))
        cached = session
    }

    /** Updates the business number after the server reported a new one. */
    fun updateBusinessNumber(number: String?) {
        val current = load() ?: return
        if (current.businessNumber != number) save(current.copy(businessNumber = number))
    }

    /** Forgets the session and its calling token. A pending revoke is kept, see [pendingRevoke]. */
    fun clear() {
        cached = null
        store.remove(KEY_SESSION)
        clearCallingToken()
    }

    fun loadCallingToken(): CallingToken? {
        cachedToken?.let { return it }
        val stored = decrypt(KEY_CALLING_TOKEN, StoredCallingToken::class.java)?.toToken()
        if (stored == null) store.remove(KEY_CALLING_TOKEN)
        return stored.also { cachedToken = it }
    }

    fun saveCallingToken(token: CallingToken) {
        encrypt(KEY_CALLING_TOKEN, StoredCallingToken(VERSION, token.token, token.expiresAtMillis))
        cachedToken = token
    }

    fun clearCallingToken() {
        cachedToken = null
        store.remove(KEY_CALLING_TOKEN)
    }

    /**
     * A session the user signed out of while the server could not be reached. The app
     * revokes it as soon as it can, so signing out always ends the session on the server.
     */
    var pendingRevoke: AppSession?
        get() = decrypt(KEY_PENDING_REVOKE, StoredSession::class.java)?.toSession()
        set(value) {
            if (value == null) store.remove(KEY_PENDING_REVOKE) else encrypt(KEY_PENDING_REVOKE, StoredSession.from(value))
        }

    /** The current Firebase Cloud Messaging token. Not a secret, but kept with the account. */
    var fcmToken: String?
        get() = store.getString(KEY_FCM_TOKEN)
        set(value) {
            if (value == null) store.remove(KEY_FCM_TOKEN) else store.putString(KEY_FCM_TOKEN, value)
        }

    private fun <T> decrypt(key: String, type: Class<T>): T? {
        val encoded = store.getString(key) ?: return null
        return try {
            val plaintext = cipher.decrypt(Base64.getDecoder().decode(encoded))
            gson.fromJson(String(plaintext, Charsets.UTF_8), type)
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: JsonParseException) {
            null
        } catch (_: java.security.GeneralSecurityException) {
            null
        }
    }

    private fun encrypt(key: String, value: Any) {
        val ciphertext = cipher.encrypt(gson.toJson(value).toByteArray(Charsets.UTF_8))
        store.putString(key, Base64.getEncoder().encodeToString(ciphertext))
    }

    /**
     * The on-disk shape, versioned so a later version can migrate it.
     *
     * Gson fills these fields by reflection. `@SerializedName` fixes each JSON name, so R8 may
     * rename the fields in a release build without changing what is stored, and Gson's own
     * shipped R8 rules keep every field so annotated (and the no-argument constructor) in place.
     */
    private data class StoredSession(
        @field:SerializedName("version") val version: Int? = null,
        @field:SerializedName("token") val token: String? = null,
        @field:SerializedName("deviceId") val deviceId: String? = null,
        @field:SerializedName("email") val email: String? = null,
        @field:SerializedName("businessNumber") val businessNumber: String? = null,
    ) {
        fun toSession(): AppSession? {
            if (version != VERSION) return null
            return AppSession(
                token = token?.takeIf { it.isNotBlank() } ?: return null,
                deviceId = deviceId?.takeIf { it.isNotBlank() } ?: return null,
                email = email.orEmpty(),
                businessNumber = businessNumber?.takeIf { it.isNotBlank() },
            )
        }

        override fun toString(): String = "StoredSession(version=$version)"

        companion object {
            fun from(s: AppSession) = StoredSession(VERSION, s.token, s.deviceId, s.email, s.businessNumber)
        }
    }

    /** Stored like [StoredSession], with the same `@SerializedName` reason. */
    private data class StoredCallingToken(
        @field:SerializedName("version") val version: Int? = null,
        @field:SerializedName("token") val token: String? = null,
        @field:SerializedName("expiresAtMillis") val expiresAtMillis: Long? = null,
    ) {
        fun toToken(): CallingToken? {
            if (version != VERSION) return null
            return CallingToken(
                token = token?.takeIf { it.isNotBlank() } ?: return null,
                expiresAtMillis = expiresAtMillis ?: return null,
            )
        }

        override fun toString(): String = "StoredCallingToken(version=$version)"
    }

    private companion object {
        const val VERSION = 2
        const val LEGACY_KEY_CREDENTIALS = "credentials.v1"
        const val KEY_SESSION = "session.v2"
        const val KEY_CALLING_TOKEN = "calling_token.v2"
        const val KEY_PENDING_REVOKE = "pending_revoke.v2"
        const val KEY_FCM_TOKEN = "fcm_token"
    }
}
