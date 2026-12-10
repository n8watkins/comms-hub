package dev.n8builds.commshub.update

import android.content.pm.PackageInstaller
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParseException
import com.google.gson.JsonParser
import java.util.Locale

/** A build the server offers (`GET /api/app/latest`). */
data class LatestBuild(
    val versionCode: Int,
    val versionName: String,
    val sizeBytes: Long,
    /** 64 lowercase hex characters. */
    val sha256: String,
    /** Short plain text; may be empty. */
    val notes: String,
    val publishedAt: String,
)

/** What starts a check for a newer build. */
enum class CheckTrigger { APP_OPENED, BACKGROUND }

/** How a download answer is used, for [UpdatePolicy.planBody]. */
sealed interface BodyPlan {
    /** The server sent the rest of a partial file, starting at [offset]: append to it. */
    data class Append(val offset: Long) : BodyPlan

    /** The server sent the whole file: start the part file over. */
    data object Restart : BodyPlan

    /** The answer cannot be the APK we asked for. */
    data class Refuse(val problem: UpdateProblem) : BodyPlan
}

/** Why an update did not go ahead, in the terms the home screen explains. */
enum class UpdateProblem {
    /** The connection dropped or timed out; a partial download is kept. */
    NETWORK,

    /** The server refused, redirected, or answered with something that is not the APK. */
    SERVER,

    /** The server says this phone's session is no longer valid. */
    SIGNED_OUT,

    /** The finished file is not the size the server announced; it was deleted. */
    WRONG_SIZE,

    /** The finished file's SHA-256 is not the one the server announced; it was deleted. */
    WRONG_HASH,

    /** A call started or is in progress. */
    IN_CALL,

    /** The build has no https server address. */
    NOT_SET_UP,

    /** Android refused the update because it is signed with another key. */
    SIGNATURE,

    /** Not enough free space for Android to install it. */
    NO_SPACE,

    /** Android or a device policy refused the install for another reason. */
    INSTALL_FAILED,
}

/** What Android's installer reported for a session, from [PackageInstaller.EXTRA_STATUS]. */
sealed interface InstallOutcome {
    data object Installed : InstallOutcome

    /** Android needs the owner to confirm; the confirm screen comes with the status. */
    data object NeedsConfirmation : InstallOutcome

    /** The owner tapped Cancel on Android's confirm screen. */
    data object Cancelled : InstallOutcome
    data class Failed(val problem: UpdateProblem) : InstallOutcome
}

/**
 * The in-app updater's decisions, as plain functions so they are unit tested
 * (in the style of [dev.n8builds.commshub.connection.ConnectionPolicy]).
 */
object UpdatePolicy {

    /** The app checks when it opens, but not again for this long, so switching apps does not repeat it. */
    const val OPEN_CHECK_INTERVAL_MILLIS = 5 * 60 * 1000L

    /** While the background connection runs, the app checks at most once a day. */
    const val BACKGROUND_CHECK_INTERVAL_MILLIS = 24 * 60 * 60 * 1000L

    /** A background check that could not run (a call, no network, a server error) is tried again after this. */
    const val BACKGROUND_RETRY_MILLIS = 60 * 60 * 1000L

    /** No Comms Hub build comes near this; a larger size is a broken answer, not an APK. */
    const val MAX_APK_BYTES = 512L * 1024 * 1024
    const val MAX_NOTES_LENGTH = 2000

    const val FILE_PREFIX = "commshub-"
    const val APK_SUFFIX = ".apk"
    const val PART_SUFFIX = ".apk.part"

    private val SHA256 = Regex("^[0-9a-f]{64}$")
    private val VERSION_NAME = Regex("^[0-9A-Za-z._+-]{1,40}$")
    private val FILE_NAME = Regex("^commshub-(\\d{1,9})\\.apk(\\.part)?$")

    // region The server's answer

    /** The build in a `GET /api/app/latest` answer, or null when it is not one we can trust. */
    fun parseLatest(body: String?): LatestBuild? {
        val root = parseObject(body) ?: return null
        val versionCode = root.intOrNull("versionCode")?.takeIf { it > 0 } ?: return null
        val versionName = root.stringOrNull("versionName")?.takeIf { VERSION_NAME.matches(it) } ?: return null
        val size = root.longOrNull("sizeBytes")?.takeIf { it in 1..MAX_APK_BYTES } ?: return null
        val sha = root.stringOrNull("sha256")?.takeIf { SHA256.matches(it) } ?: return null
        val notes = (root.stringOrNull("notes") ?: "").trim().take(MAX_NOTES_LENGTH)
        val publishedAt = root.stringOrNull("publishedAt").orEmpty()
        return LatestBuild(versionCode, versionName, size, sha, notes, publishedAt)
    }

    /** Never downgrade: a build is offered only when its versionCode is higher than the installed one. */
    fun offeredUpdate(latest: LatestBuild?, installedVersionCode: Int): LatestBuild? =
        latest?.takeIf { it.versionCode > installedVersionCode }

    // endregion

    // region When to check

    /**
     * Whether to ask the server now. Never during a call, never signed out or offline; otherwise
     * once per [OPEN_CHECK_INTERVAL_MILLIS] when the app opens, once a day in the background.
     * A clock that moved backwards counts as due.
     */
    fun shouldCheck(
        trigger: CheckTrigger,
        lastCheckMillis: Long?,
        nowMillis: Long,
        signedIn: Boolean,
        inCall: Boolean,
        online: Boolean,
    ): Boolean {
        if (!signedIn || inCall || !online) return false
        if (lastCheckMillis == null || nowMillis < lastCheckMillis) return true
        return nowMillis - lastCheckMillis >= intervalFor(trigger)
    }

    /** How long the background loop sleeps before its next check is due. */
    fun nextBackgroundCheckDelay(lastCheckMillis: Long?, nowMillis: Long): Long {
        if (lastCheckMillis == null || nowMillis < lastCheckMillis) return 0
        return (lastCheckMillis + BACKGROUND_CHECK_INTERVAL_MILLIS - nowMillis).coerceIn(0, BACKGROUND_CHECK_INTERVAL_MILLIS)
    }

    private fun intervalFor(trigger: CheckTrigger): Long = when (trigger) {
        CheckTrigger.APP_OPENED -> OPEN_CHECK_INTERVAL_MILLIS
        CheckTrigger.BACKGROUND -> BACKGROUND_CHECK_INTERVAL_MILLIS
    }

    /**
     * At most one quiet notification per new version, and none while the app is on screen
     * (the home screen card shows it). [notifiedVersionCode] is the last version already told about.
     */
    fun shouldNotify(build: LatestBuild, notifiedVersionCode: Int, appInForeground: Boolean): Boolean =
        !appInForeground && build.versionCode > notifiedVersionCode

    // endregion

    // region Where to download from

    /** The latest-build address, only on the configured https server. */
    fun latestUrl(baseUrl: String): String? = httpsBase(baseUrl)?.let { "$it/api/app/latest" }

    /** The APK address for [versionCode], only on the configured https server. */
    fun downloadUrl(baseUrl: String, versionCode: Int): String? =
        httpsBase(baseUrl)?.takeIf { versionCode > 0 }?.let { "$it/api/app/download/$versionCode" }

    private fun httpsBase(baseUrl: String): String? {
        val base = baseUrl.trim().trimEnd('/')
        if (!base.startsWith("https://", ignoreCase = true)) return null
        val host = base.substring("https://".length)
        // Only a bare origin: no path, query, fragment or user info that could point elsewhere.
        if (host.isEmpty() || host.any { it == '/' || it == '?' || it == '#' || it == '@' || it.isWhitespace() }) return null
        return base
    }

    // endregion

    // region Downloading

    fun apkName(versionCode: Int): String = "$FILE_PREFIX$versionCode$APK_SUFFIX"
    fun partName(versionCode: Int): String = "$FILE_PREFIX$versionCode$PART_SUFFIX"

    /** Where to resume a partial download: its length if it is a real prefix of the file, else 0. */
    fun resumeFrom(partialBytes: Long, expectedSize: Long): Long =
        if (partialBytes in 1 until expectedSize) partialBytes else 0

    /**
     * Whether a download answer can be used. [requestedOffset] is where the request asked to start
     * (0 for the whole file); [contentLength] is -1 when the server did not say.
     */
    fun planBody(
        requestedOffset: Long,
        status: Int,
        contentRange: String?,
        contentLength: Long,
        expectedSize: Long,
    ): BodyPlan = when (status) {
        200 -> if (contentLength == -1L || contentLength == expectedSize) {
            BodyPlan.Restart
        } else {
            BodyPlan.Refuse(UpdateProblem.WRONG_SIZE)
        }
        206 -> {
            val range = parseContentRange(contentRange)
            when {
                requestedOffset <= 0 || range == null -> BodyPlan.Refuse(UpdateProblem.SERVER)
                range.first != requestedOffset || range.last != expectedSize - 1 -> BodyPlan.Refuse(UpdateProblem.SERVER)
                range.total != null && range.total != expectedSize -> BodyPlan.Refuse(UpdateProblem.WRONG_SIZE)
                contentLength != -1L && contentLength != expectedSize - requestedOffset -> BodyPlan.Refuse(UpdateProblem.WRONG_SIZE)
                else -> BodyPlan.Append(requestedOffset)
            }
        }
        401 -> BodyPlan.Refuse(UpdateProblem.SIGNED_OUT)
        else -> BodyPlan.Refuse(UpdateProblem.SERVER)
    }

    private data class ContentRange(val first: Long, val last: Long, val total: Long?)

    /** `bytes 100-199/200` (total may be `*`). */
    private fun parseContentRange(value: String?): ContentRange? {
        val match = Regex("^bytes (\\d+)-(\\d+)/(\\d+|\\*)$").matchEntire(value?.trim() ?: return null) ?: return null
        val first = match.groupValues[1].toLongOrNull() ?: return null
        val last = match.groupValues[2].toLongOrNull() ?: return null
        val total = match.groupValues[3].takeIf { it != "*" }?.let { it.toLongOrNull() ?: return null }
        return if (last >= first) ContentRange(first, last, total) else null
    }

    /** Checks a finished file against what the server announced. Null when it matches. */
    fun verify(actualSize: Long, actualSha256: String, build: LatestBuild): UpdateProblem? = when {
        actualSize != build.sizeBytes -> UpdateProblem.WRONG_SIZE
        !actualSha256.equals(build.sha256, ignoreCase = false) -> UpdateProblem.WRONG_HASH
        else -> null
    }

    /**
     * Which files in the updates folder to delete: anything that is not one of ours, any build
     * that is not newer than the installed one (so the APK of a finished update goes on the next
     * start), and, when [keepVersionCode] is known, any other version than that one.
     */
    fun filesToDelete(names: List<String>, installedVersionCode: Int, keepVersionCode: Int?): List<String> =
        names.filter { name ->
            val code = FILE_NAME.matchEntire(name)?.groupValues?.get(1)?.toIntOrNull()
            code == null || code <= installedVersionCode || (keepVersionCode != null && code != keepVersionCode)
        }

    // endregion

    // region Installing

    fun installOutcome(status: Int): InstallOutcome = when (status) {
        PackageInstaller.STATUS_SUCCESS -> InstallOutcome.Installed
        PackageInstaller.STATUS_PENDING_USER_ACTION -> InstallOutcome.NeedsConfirmation
        PackageInstaller.STATUS_FAILURE_ABORTED -> InstallOutcome.Cancelled
        // A different signing key: Android reports the clash with the installed app as a conflict.
        PackageInstaller.STATUS_FAILURE_CONFLICT -> InstallOutcome.Failed(UpdateProblem.SIGNATURE)
        PackageInstaller.STATUS_FAILURE_STORAGE -> InstallOutcome.Failed(UpdateProblem.NO_SPACE)
        PackageInstaller.STATUS_FAILURE_INVALID -> InstallOutcome.Failed(UpdateProblem.WRONG_HASH)
        else -> InstallOutcome.Failed(UpdateProblem.INSTALL_FAILED)
    }

    // endregion

    /** "98.4 MB": decimal megabytes, as Android's own storage screens count them. */
    fun sizeLabel(bytes: Long): String = String.format(Locale.US, "%.1f MB", bytes.coerceAtLeast(0) / 1_000_000.0)

    // region JSON

    private fun parseObject(body: String?): JsonObject? = try {
        body?.let { JsonParser.parseString(it) }?.takeIf { it.isJsonObject }?.asJsonObject
    } catch (_: JsonParseException) {
        null
    } catch (_: IllegalStateException) {
        null
    }

    private fun JsonObject.primitive(name: String): JsonElement? = get(name)?.takeIf { it.isJsonPrimitive }

    private fun JsonObject.stringOrNull(name: String): String? =
        primitive(name)?.takeIf { it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.longOrNull(name: String): Long? {
        val value = primitive(name)?.takeIf { it.asJsonPrimitive.isNumber } ?: return null
        val number = value.asBigDecimal
        return try {
            number.longValueExact()
        } catch (_: ArithmeticException) {
            null
        }
    }

    private fun JsonObject.intOrNull(name: String): Int? =
        longOrNull(name)?.takeIf { it in 1..Int.MAX_VALUE.toLong() }?.toInt()

    // endregion
}
