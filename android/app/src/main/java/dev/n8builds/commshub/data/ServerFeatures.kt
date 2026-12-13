package dev.n8builds.commshub.data

import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResponses
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * What the server offers beyond calls, read from `GET /api/status`.
 *
 * [texting] is `status.texting`; a missing field is false. [history] is whether the server has the person history
 * (`GET /api/people/:number/history`): it ships with the same Worker version that added `status.texting`, so a status
 * without that field means a Worker too old for it, and the app shows no way in to it.
 *
 * [dataControls] is `status.dataControls`: the server has retention, the storage view and "delete this person's data".
 * Without it Settings shows no "Data and storage" and the person screen no delete.
 */
data class ServerFeatures(val texting: Boolean = false, val history: Boolean = false, val dataControls: Boolean = false) {
    companion object {
        /** Before the server has answered once: nothing beyond calls is shown. */
        val NONE = ServerFeatures()
    }
}

object StatusParser {
    /** `GET /api/status`: `{status: {..., texting}}`; null when the answer has another shape. */
    fun features(body: String?): ServerFeatures? {
        val status = HubResponses.parse(body)?.get("status")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
        val texting = status.get("texting")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean
            ?: return ServerFeatures.NONE
        val dataControls = status.get("dataControls")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean ?: false
        return ServerFeatures(texting = texting, history = true, dataControls = dataControls)
    }
}

fun interface StatusApi {
    suspend fun features(session: AppSession): HubResult<ServerFeatures>
}

class HttpStatusApi(baseUrl: String, isOnline: () -> Boolean) : StatusApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun features(session: AppSession): HubResult<ServerFeatures> =
        http.request("GET", "/api/status", session, read = StatusParser::features)
}

/**
 * The server's features as the app last heard them. Asked when the app comes to the front and after sign-in; the last
 * answer is kept in the plain settings file (two flags, nothing private) so the screens do not flicker at start.
 * A failed request keeps the last answer. Signing out forgets it.
 *
 * A texting route that answers `texting_off`, or a person history that answers 404, switches the feature off here at
 * once, so a server switched off between two refreshes hides the screens without an error.
 */
class ServerFeaturesStore(
    private val scope: CoroutineScope,
    private val api: StatusApi,
    private val session: () -> AppSession?,
    private val onSessionRevoked: () -> Unit,
    private val store: KeyValueStore,
) {
    private val _features = MutableStateFlow(load())
    val features: StateFlow<ServerFeatures> = _features.asStateFlow()
    private var job: Job? = null

    /** Asks the server again; a refresh already running is replaced. */
    fun refresh() {
        job?.cancel()
        job = scope.launch { refreshNow() }
    }

    /** Asks the server and returns what is known afterwards (the last answer when this one failed). */
    suspend fun refreshNow(): ServerFeatures {
        val current = session() ?: run {
            set(ServerFeatures.NONE)
            return ServerFeatures.NONE
        }
        when (val result = api.features(current)) {
            is HubResult.Ok -> if (session()?.deviceId == current.deviceId) set(result.value)
            is HubResult.Failed -> if (result.error == HubError.SessionRevoked) onSessionRevoked()
        }
        return _features.value
    }

    /** A texting route answered `texting_off`. */
    fun textingSwitchedOff() = set(_features.value.copy(texting = false))

    /** The person history answered 404: this server does not have it. */
    fun historyMissing() = set(_features.value.copy(history = false))

    /** A retention or storage route answered 404: this server does not have them. */
    fun dataControlsMissing() = set(_features.value.copy(dataControls = false))

    fun clear() {
        job?.cancel()
        set(ServerFeatures.NONE)
    }

    private fun set(value: ServerFeatures) {
        _features.value = value
        store.putString(KEY, "${if (value.texting) 1 else 0}${if (value.history) 1 else 0}${if (value.dataControls) 1 else 0}")
    }

    private fun load(): ServerFeatures {
        val saved = store.getString(KEY) ?: return ServerFeatures.NONE
        // Two flags were kept before dataControls existed; such a value reads with it off until the next refresh.
        if (saved.length != 2 && saved.length != 3) return ServerFeatures.NONE
        return ServerFeatures(texting = saved[0] == '1', history = saved[1] == '1', dataControls = saved.getOrNull(2) == '1')
    }

    private companion object {
        const val KEY = "server_features"
    }
}
