package dev.n8builds.commshub.update

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePolicyTest {

    private val sha = "0123456789abcdef".repeat(4)
    private val build = LatestBuild(4, "0.1.3", 98_353_896, sha, "Call history", "2026-12-09T12:00:00Z")

    private fun latest(
        versionCode: String = "4",
        versionName: String = "\"0.1.3\"",
        sizeBytes: String = "98353896",
        sha256: String = "\"$sha\"",
        notes: String = "\"  Call history  \"",
    ) = """{"versionCode":$versionCode,"versionName":$versionName,"sizeBytes":$sizeBytes,"sha256":$sha256,""" +
        """"notes":$notes,"publishedAt":"2026-12-09T12:00:00Z"}"""

    // region parseLatest

    @Test
    fun `reads the contract's answer and trims the notes`() {
        assertEquals(build, UpdatePolicy.parseLatest(latest()))
    }

    @Test
    fun `empty or missing notes are fine`() {
        assertEquals("", UpdatePolicy.parseLatest(latest(notes = "\"\""))?.notes)
        assertEquals("", UpdatePolicy.parseLatest(latest(notes = "null"))?.notes)
    }

    @Test
    fun `an answer that cannot be trusted is no build`() {
        listOf(
            latest(versionCode = "0"),
            latest(versionCode = "-1"),
            latest(versionCode = "3.5"),
            latest(versionCode = "\"4\""),
            latest(versionCode = "99999999999"),
            latest(versionName = "\"\""),
            latest(versionName = "\"0.1.3 <script>\""),
            latest(sizeBytes = "0"),
            latest(sizeBytes = "${UpdatePolicy.MAX_APK_BYTES + 1}"),
            latest(sha256 = "\"${sha.uppercase()}\""),
            latest(sha256 = "\"${sha.dropLast(1)}\""),
            latest(sha256 = "\"${sha.dropLast(1)}g\""),
            "not json",
            "[]",
            "",
        ).forEach { assertNull(it, UpdatePolicy.parseLatest(it)) }
        assertNull(UpdatePolicy.parseLatest(null))
    }

    @Test
    fun `very long notes are cut`() {
        val long = "a".repeat(UpdatePolicy.MAX_NOTES_LENGTH + 50)
        assertEquals(UpdatePolicy.MAX_NOTES_LENGTH, UpdatePolicy.parseLatest(latest(notes = "\"$long\""))?.notes?.length)
    }

    // endregion

    @Test
    fun `never downgrade or reinstall the same version`() {
        assertEquals(build, UpdatePolicy.offeredUpdate(build, installedVersionCode = 3))
        assertNull(UpdatePolicy.offeredUpdate(build, installedVersionCode = 4))
        assertNull(UpdatePolicy.offeredUpdate(build, installedVersionCode = 5))
        assertNull(UpdatePolicy.offeredUpdate(null, installedVersionCode = 3))
    }

    // region When to check

    private val now = 10_000_000_000L
    private val minute = 60_000L
    private val day = 24 * 60 * minute

    private fun check(
        trigger: CheckTrigger,
        last: Long?,
        signedIn: Boolean = true,
        inCall: Boolean = false,
        online: Boolean = true,
    ) = UpdatePolicy.shouldCheck(trigger, last, now, signedIn, inCall, online)

    @Test
    fun `opening the app checks, but not again within five minutes`() {
        assertTrue(check(CheckTrigger.APP_OPENED, last = null))
        assertFalse(check(CheckTrigger.APP_OPENED, last = now - 4 * minute))
        assertTrue(check(CheckTrigger.APP_OPENED, last = now - 5 * minute))
    }

    @Test
    fun `the background check runs at most once a day`() {
        assertTrue(check(CheckTrigger.BACKGROUND, last = null))
        assertFalse(check(CheckTrigger.BACKGROUND, last = now - 23 * 60 * minute))
        assertTrue(check(CheckTrigger.BACKGROUND, last = now - day))
    }

    @Test
    fun `never during a call, signed out or offline`() {
        CheckTrigger.entries.forEach { trigger ->
            assertFalse(check(trigger, last = null, inCall = true))
            assertFalse(check(trigger, last = null, signedIn = false))
            assertFalse(check(trigger, last = null, online = false))
        }
    }

    @Test
    fun `a clock that went backwards counts as due`() {
        assertTrue(check(CheckTrigger.BACKGROUND, last = now + day))
        assertEquals(0L, UpdatePolicy.nextBackgroundCheckDelay(now + day, now))
    }

    @Test
    fun `the background loop sleeps until a day after the last check`() {
        assertEquals(0L, UpdatePolicy.nextBackgroundCheckDelay(null, now))
        assertEquals(day - 60 * minute, UpdatePolicy.nextBackgroundCheckDelay(now - 60 * minute, now))
        assertEquals(0L, UpdatePolicy.nextBackgroundCheckDelay(now - 3 * day, now))
    }

    @Test
    fun `one quiet notification per new version, none while the app is on screen`() {
        assertTrue(UpdatePolicy.shouldNotify(build, notifiedVersionCode = 3, appInForeground = false))
        assertFalse(UpdatePolicy.shouldNotify(build, notifiedVersionCode = 4, appInForeground = false))
        assertFalse(UpdatePolicy.shouldNotify(build, notifiedVersionCode = 3, appInForeground = true))
        assertTrue(UpdatePolicy.shouldNotify(build.copy(versionCode = 5), notifiedVersionCode = 4, appInForeground = false))
    }

    // endregion

    // region Addresses

    @Test
    fun `only the configured https server`() {
        val base = "https://comms.example.dev"
        assertEquals("$base/api/app/latest", UpdatePolicy.latestUrl(base))
        assertEquals("$base/api/app/latest", UpdatePolicy.latestUrl("$base/"))
        assertEquals("$base/api/app/download/4", UpdatePolicy.downloadUrl(base, 4))
        assertNull(UpdatePolicy.latestUrl("http://comms.example.dev"))
        assertNull(UpdatePolicy.latestUrl(""))
        assertNull(UpdatePolicy.latestUrl("https://"))
        assertNull(UpdatePolicy.latestUrl("https://evil.example@comms.example.dev"))
        assertNull(UpdatePolicy.latestUrl("https://comms.example.dev/other"))
        assertNull(UpdatePolicy.latestUrl("https://comms.example.dev?x=1"))
        assertNull(UpdatePolicy.downloadUrl(base, 0))
    }

    // endregion

    // region Downloading

    @Test
    fun `a partial file resumes only when it is a real prefix`() {
        assertEquals(1000L, UpdatePolicy.resumeFrom(1000, 5000))
        assertEquals(0L, UpdatePolicy.resumeFrom(0, 5000))
        assertEquals(0L, UpdatePolicy.resumeFrom(5000, 5000))
        assertEquals(0L, UpdatePolicy.resumeFrom(6000, 5000))
    }

    @Test
    fun `a whole-file answer starts over, and must have the announced length`() {
        assertEquals(BodyPlan.Restart, UpdatePolicy.planBody(0, 200, null, 5000, 5000))
        assertEquals(BodyPlan.Restart, UpdatePolicy.planBody(0, 200, null, -1, 5000))
        // The server ignored the Range: start over instead of appending.
        assertEquals(BodyPlan.Restart, UpdatePolicy.planBody(1000, 200, null, 5000, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.WRONG_SIZE), UpdatePolicy.planBody(0, 200, null, 4000, 5000))
    }

    @Test
    fun `a partial answer is appended only when it continues exactly where the file stopped`() {
        assertEquals(BodyPlan.Append(1000), UpdatePolicy.planBody(1000, 206, "bytes 1000-4999/5000", 4000, 5000))
        assertEquals(BodyPlan.Append(1000), UpdatePolicy.planBody(1000, 206, "bytes 1000-4999/*", -1, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.SERVER), UpdatePolicy.planBody(1000, 206, "bytes 900-4999/5000", 4100, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.SERVER), UpdatePolicy.planBody(1000, 206, "bytes 1000-3999/5000", 3000, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.WRONG_SIZE), UpdatePolicy.planBody(1000, 206, "bytes 1000-4999/6000", 4000, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.WRONG_SIZE), UpdatePolicy.planBody(1000, 206, "bytes 1000-4999/5000", 10, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.SERVER), UpdatePolicy.planBody(1000, 206, "garbage", 4000, 5000))
        assertEquals(BodyPlan.Refuse(UpdateProblem.SERVER), UpdatePolicy.planBody(0, 206, "bytes 0-4999/5000", 5000, 5000))
    }

    @Test
    fun `redirects and errors are refused`() {
        listOf(301, 302, 307, 308, 404, 416, 500).forEach {
            assertEquals(BodyPlan.Refuse(UpdateProblem.SERVER), UpdatePolicy.planBody(0, it, null, -1, 5000))
        }
        assertEquals(BodyPlan.Refuse(UpdateProblem.SIGNED_OUT), UpdatePolicy.planBody(0, 401, null, -1, 5000))
    }

    @Test
    fun `verify checks the size, then the hash`() {
        assertNull(UpdatePolicy.verify(build.sizeBytes, sha, build))
        assertEquals(UpdateProblem.WRONG_SIZE, UpdatePolicy.verify(build.sizeBytes - 1, sha, build))
        assertEquals(UpdateProblem.WRONG_HASH, UpdatePolicy.verify(build.sizeBytes, "f".repeat(64), build))
        assertEquals(UpdateProblem.WRONG_HASH, UpdatePolicy.verify(build.sizeBytes, sha.uppercase(), build))
    }

    @Test
    fun `old APKs are cleaned up, the offered one is kept`() {
        val names = listOf("commshub-3.apk", "commshub-4.apk.part", "commshub-5.apk", "stray.tmp", "commshub-x.apk")
        // On start: anything not newer than the installed version 3, and anything not ours.
        assertEquals(
            listOf("commshub-3.apk", "stray.tmp", "commshub-x.apk"),
            UpdatePolicy.filesToDelete(names, installedVersionCode = 3, keepVersionCode = null),
        )
        // Once version 5 is the offer, the partial version 4 goes too.
        assertEquals(
            listOf("commshub-3.apk", "commshub-4.apk.part", "stray.tmp", "commshub-x.apk"),
            UpdatePolicy.filesToDelete(names, installedVersionCode = 3, keepVersionCode = 5),
        )
        // After the update to 5 is installed, everything goes.
        assertEquals(names, UpdatePolicy.filesToDelete(names, installedVersionCode = 5, keepVersionCode = null))
        assertEquals("commshub-4.apk", UpdatePolicy.apkName(4))
        assertEquals("commshub-4.apk.part", UpdatePolicy.partName(4))
    }

    // endregion

    @Test
    fun `installer statuses become what the card says`() {
        assertEquals(InstallOutcome.Installed, UpdatePolicy.installOutcome(PackageInstaller.STATUS_SUCCESS))
        assertEquals(InstallOutcome.NeedsConfirmation, UpdatePolicy.installOutcome(PackageInstaller.STATUS_PENDING_USER_ACTION))
        assertEquals(InstallOutcome.Cancelled, UpdatePolicy.installOutcome(PackageInstaller.STATUS_FAILURE_ABORTED))
        assertEquals(InstallOutcome.Failed(UpdateProblem.SIGNATURE), UpdatePolicy.installOutcome(PackageInstaller.STATUS_FAILURE_CONFLICT))
        assertEquals(InstallOutcome.Failed(UpdateProblem.NO_SPACE), UpdatePolicy.installOutcome(PackageInstaller.STATUS_FAILURE_STORAGE))
        assertEquals(InstallOutcome.Failed(UpdateProblem.WRONG_HASH), UpdatePolicy.installOutcome(PackageInstaller.STATUS_FAILURE_INVALID))
        assertEquals(InstallOutcome.Failed(UpdateProblem.INSTALL_FAILED), UpdatePolicy.installOutcome(PackageInstaller.STATUS_FAILURE_BLOCKED))
        assertEquals(InstallOutcome.Failed(UpdateProblem.INSTALL_FAILED), UpdatePolicy.installOutcome(PackageInstaller.STATUS_FAILURE))
    }

    @Test
    fun `sizes are shown in decimal megabytes`() {
        assertEquals("98.4 MB", UpdatePolicy.sizeLabel(98_353_896))
        assertEquals("0.0 MB", UpdatePolicy.sizeLabel(0))
        assertEquals("1.5 MB", UpdatePolicy.sizeLabel(1_500_000))
    }
}
