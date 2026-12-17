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
 *
 * The two choices the owner makes with the top-bar line control are kept too (the keypad's "From" line and the line
 * the Calls and Messages lists are narrowed to), so they survive a restart; sign-out deletes them with the list.
 * A remembered line that is no longer one of the account's is ignored (see [FromLine.selected], [LineFilter.effective]).
 */
class LineDirectory(
    private val api: LinesApi,
    private val cipher: SecretCipher,
    private val store: KeyValueStore,
) {
    private val gson = Gson()
    private val _lines = MutableStateFlow(readCopy())
    val lines: StateFlow<List<LineInfo>> = _lines.asStateFlow()

    private val _picked = MutableStateFlow(store.getString(PICKED_KEY))

    /** The owner's pick in the "From" picker, kept across restarts; [selected] falls back to the default line. */
    val picked: StateFlow<String?> = _picked.asStateFlow()

    private val _filter = MutableStateFlow(store.getString(FILTER_KEY))

    /** The line the Calls and Messages lists are narrowed to, or null for all lines; read it through [LineFilter.effective]. */
    val filter: StateFlow<String?> = _filter.asStateFlow()

    fun line(id: String?): LineInfo? = id?.let { wanted -> _lines.value.firstOrNull { it.id == wanted } }

    /** The line the picker is on now; null with fewer than two lines. */
    fun selected(): LineInfo? = FromLine.selected(_lines.value, _picked.value)

    fun pick(id: String) {
        _picked.value = id
        store.putString(PICKED_KEY, id)
    }

    /** Narrows Calls and Messages to the line [id], or shows every line again with null. */
    fun setFilter(id: String?) {
        _filter.value = id
        if (id == null) store.remove(FILTER_KEY) else store.putString(FILTER_KEY, id)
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
        _filter.value = null
        store.remove(KEY)
        store.remove(PICKED_KEY)
        store.remove(FILTER_KEY)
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
        const val PICKED_KEY = "lines_from"
        const val FILTER_KEY = "lines_filter"
        val LIST_TYPE = object : TypeToken<List<LineInfo>>() {}.type
    }
}
