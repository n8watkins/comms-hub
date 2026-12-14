package dev.n8builds.commshub.data

import com.google.gson.Gson
import com.google.gson.JsonParseException
import com.google.gson.reflect.TypeToken
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.Base64

/**
 * The lines the app knows of (`GET /api/lines`), and which one the "From" picker is on.
 *
 * The list is kept on the phone (encrypted, like the call list copy: names and the last digits are the owner's
 * business) so a call that wakes the app can name its line before the first request has finished. It is replaced by
 * every successful refresh and deleted on sign-out.
 */
class LineDirectory(
    private val api: LinesApi,
    private val cipher: SecretCipher,
    private val store: KeyValueStore,
) {
    private val gson = Gson()
    private val _lines = MutableStateFlow(readCopy())
    val lines: StateFlow<List<LineInfo>> = _lines.asStateFlow()

    private val _picked = MutableStateFlow<String?>(null)

    /** The owner's pick in the "From" picker, kept while the app runs; [selected] falls back to the default line. */
    val picked: StateFlow<String?> = _picked.asStateFlow()

    fun line(id: String?): LineInfo? = id?.let { wanted -> _lines.value.firstOrNull { it.id == wanted } }

    /** The line the picker is on now; null with fewer than two lines. */
    fun selected(): LineInfo? = FromLine.selected(_lines.value, _picked.value)

    fun pick(id: String) {
        _picked.value = id
    }

    /** The line id to send as a call's `X-Hub-Line` header (see [FromLine.header]). */
    fun headerFor(requested: String?): String? = FromLine.header(_lines.value, _picked.value, requested)

    /** Asks the server for the lines. A failed answer keeps what the app already has. Returns whether the list changed. */
    suspend fun refresh(session: AppSession): Boolean {
        val result = api.lines(session)
        if (result !is HubResult.Ok || result.value.isEmpty()) return false
        if (result.value == _lines.value) return false
        _lines.value = result.value
        writeCopy(result.value)
        return true
    }

    fun clear() {
        _lines.value = emptyList()
        _picked.value = null
        store.remove(KEY)
    }

    private fun readCopy(): List<LineInfo> {
        val encoded = store.getString(KEY) ?: return emptyList()
        return try {
            val plain = cipher.decrypt(Base64.getDecoder().decode(encoded))
            gson.fromJson<List<LineInfo>>(String(plain, Charsets.UTF_8), LIST_TYPE).orEmpty().filter { it.id.isNotEmpty() }
        } catch (_: IllegalArgumentException) {
            emptyList()
        } catch (_: JsonParseException) {
            emptyList()
        } catch (_: java.security.GeneralSecurityException) {
            emptyList()
        }
    }

    private fun writeCopy(lines: List<LineInfo>) {
        val cipherText = cipher.encrypt(gson.toJson(lines).toByteArray(Charsets.UTF_8))
        store.putString(KEY, Base64.getEncoder().encodeToString(cipherText))
    }

    private companion object {
        const val KEY = "lines"
        val LIST_TYPE = object : TypeToken<List<LineInfo>>() {}.type
    }
}
