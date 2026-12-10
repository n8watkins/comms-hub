package dev.n8builds.commshub.data

import com.google.gson.JsonObject
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import java.net.URLEncoder

/** The block list routes the app uses: block a number, take it off again. */
interface BlockListApi {
    /** `POST /api/blocked`: also fine when the number was blocked already. */
    suspend fun block(session: AppSession, number: String): HubResult<Unit>

    /** `DELETE /api/blocked/<number>`: also fine when the number was not blocked. */
    suspend fun unblock(session: AppSession, number: String): HubResult<Unit>
}

object BlockListRequests {
    /** The JSON body that blocks [number]. */
    fun blockBody(number: String): String = JsonObject().apply { addProperty("number", number) }.toString()

    fun unblockPath(number: String): String = "/api/blocked/${URLEncoder.encode(number, "UTF-8")}"

    /** The server answers 404 when the number was not blocked; the owner wanted it unblocked, so that is done. */
    fun unblockResult(result: HubResult<Unit>): HubResult<Unit> =
        if (result is HubResult.Failed && (result.error as? HubError.Refused)?.code == "not_found") HubResult.Ok(Unit) else result
}

class HttpBlockListApi(baseUrl: String, isOnline: () -> Boolean) : BlockListApi {
    private val http = OwnerHttp(baseUrl, isOnline)

    override suspend fun block(session: AppSession, number: String): HubResult<Unit> =
        http.request("POST", "/api/blocked", session, jsonBody = BlockListRequests.blockBody(number)) { Unit }

    override suspend fun unblock(session: AppSession, number: String): HubResult<Unit> =
        BlockListRequests.unblockResult(http.request("DELETE", BlockListRequests.unblockPath(number), session) { Unit })
}
