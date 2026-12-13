package dev.n8builds.commshub.data

import com.google.gson.Gson
import com.google.gson.JsonParseException
import com.google.gson.annotations.SerializedName
import java.util.Base64

/**
 * The first page of the call list, kept on the phone so the list still shows when there is no
 * connection. The server stays the only history: this is a copy of what was last on screen, and
 * it is replaced by every successful refresh.
 *
 * Caller names and numbers are private, so the copy is encrypted like the session ([SecretCipher]),
 * is tied to the session that loaded it, and is deleted on sign-out. Nothing is cached for a
 * call's detail, its summary text or its audio.
 */
class CallListCache(
    private val cipher: SecretCipher,
    private val store: KeyValueStore,
    /** The key the copy is kept under, so the voicemail list can have its own beside the call list. */
    private val key: String = KEY,
) {
    private val gson = Gson()

    /** The cached calls of [deviceId]'s session, or null when there are none or they cannot be read. */
    fun load(deviceId: String): List<CallItem>? {
        val encoded = store.getString(key) ?: return null
        val stored = try {
            val plain = cipher.decrypt(Base64.getDecoder().decode(encoded))
            gson.fromJson(String(plain, Charsets.UTF_8), Stored::class.java)
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: JsonParseException) {
            null
        } catch (_: java.security.GeneralSecurityException) {
            null
        }
        if (stored == null || stored.version != VERSION || stored.deviceId != deviceId) {
            clear()
            return null
        }
        return stored.calls
            .orEmpty()
            .filter { it.id != null && it.startedAt != null }
            .map { it.toItem() }
    }

    fun save(deviceId: String, calls: List<CallItem>) {
        val stored = Stored(VERSION, deviceId, calls.take(MAX_ITEMS).map(StoredCall::from))
        val cipherText = cipher.encrypt(gson.toJson(stored).toByteArray(Charsets.UTF_8))
        store.putString(key, Base64.getEncoder().encodeToString(cipherText))
    }

    fun clear() {
        store.remove(key)
    }

    /**
     * The on-disk shape, versioned and tolerant of missing fields.
     *
     * Gson fills these fields by reflection. `@SerializedName` fixes each JSON name, so R8 may
     * rename the fields in a release build without changing what is stored (the names are the
     * ones already on disk), and Gson's shipped R8 rules keep every field so annotated.
     */
    private data class Stored(
        @field:SerializedName("version") val version: Int? = null,
        @field:SerializedName("deviceId") val deviceId: String? = null,
        @field:SerializedName("calls") val calls: List<StoredCall>? = null,
    )

    /** Stored like [Stored], with the same `@SerializedName` reason. */
    private data class StoredCall(
        @field:SerializedName("id") val id: String? = null,
        @field:SerializedName("from") val from: String? = null,
        @field:SerializedName("name") val name: String? = null,
        @field:SerializedName("kind") val kind: String? = null,
        @field:SerializedName("startedAt") val startedAt: String? = null,
        @field:SerializedName("durationSecs") val durationSecs: Int? = null,
        @field:SerializedName("audio") val audio: String? = null,
        @field:SerializedName("gist") val gist: String? = null,
        @field:SerializedName("isSpam") val isSpam: Boolean? = null,
        @field:SerializedName("seen") val seen: Boolean? = null,
        @field:SerializedName("recordingSecs") val recordingSecs: Int? = null,
    ) {
        fun toItem() = CallItem(
            id = id.orEmpty(),
            from = from,
            name = name,
            kind = kind?.let { runCatching { CallKind.valueOf(it) }.getOrNull() } ?: CallKind.OTHER,
            startedAt = startedAt.orEmpty(),
            durationSecs = durationSecs,
            audio = audio?.let { runCatching { AudioStatus.valueOf(it) }.getOrNull() } ?: AudioStatus.NONE,
            gist = gist,
            isSpam = isSpam ?: false,
            seen = seen ?: true,
            recordingSecs = recordingSecs,
        )

        companion object {
            fun from(c: CallItem) = StoredCall(
                c.id, c.from, c.name, c.kind.name, c.startedAt, c.durationSecs, c.audio.name, c.gist, c.isSpam, c.seen, c.recordingSecs,
            )
        }
    }

    companion object {
        /** The key of the recent calls copy and of the voicemail copy (see the constructor). */
        const val KEY = "call_list.v1"
        /** The old Voicemail tab's copy; it is deleted at sign-out and never read. */
        const val VOICEMAIL_KEY = "voicemail_list.v1"
        const val MESSAGES_KEY = "messages_list.v1"
        private const val VERSION = 1
        private const val MAX_ITEMS = 100
    }
}
