package dev.n8builds.commshub.update

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.content.IntentCompat
import androidx.core.net.toUri
import dev.n8builds.commshub.CommsHubApp
import java.io.File

/**
 * Hands a verified APK to Android's installer through a [PackageInstaller] session.
 *
 * Why a session and not an ACTION_VIEW intent with a FileProvider: the APK never leaves app-private
 * storage (no content provider, nothing another app can read), Android reports the result back
 * (installed, cancelled, wrong signing key, no space) so the home screen can say what happened, and
 * ACTION_INSTALL_PACKAGE, the intent route's action, is deprecated since Android 10.
 *
 * Android still shows its own confirm screen: the app was installed from a file, so it is not the
 * installer of record and cannot update itself silently.
 */
class UpdateInstaller(private val context: Context) {

    /** Whether the owner has allowed "Install unknown apps" for Comms Hub. */
    fun allowed(): Boolean = context.packageManager.canRequestPackageInstalls()

    /** The system screen where the owner allows "Install unknown apps" for this app. */
    fun allowSettingsIntent(): Intent =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${context.packageName}".toUri())

    /**
     * Writes [apk] into a new install session and commits it. Blocking: call off the main thread.
     * The result arrives at [UpdateInstallReceiver]. Returns the session id.
     */
    fun install(apk: File, versionCode: Int): Int {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
            setInstallReason(PackageManager.INSTALL_REASON_USER)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Skips the confirm screen only where Android allows it (this app installed the
                // current version); otherwise Android asks as usual.
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val sessionId = installer.createSession(params)
        try {
            installer.openSession(sessionId).use { session ->
                session.openWrite("base.apk", 0, apk.length()).use { output ->
                    apk.inputStream().use { input -> input.copyTo(output, COPY_BUFFER_BYTES) }
                    session.fsync(output)
                }
                val callback = Intent(context, UpdateInstallReceiver::class.java)
                    .setPackage(context.packageName)
                    .putExtra(EXTRA_VERSION_CODE, versionCode)
                // Mutable so the installer can add its status; explicit, so only our receiver gets it.
                val pending = PendingIntent.getBroadcast(
                    context,
                    sessionId,
                    callback,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                )
                session.commit(pending.intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(sessionId) }
            throw e
        }
        return sessionId
    }

    /** Drops a session that was never confirmed, before starting a new one. */
    fun abandon(sessionId: Int) {
        runCatching { context.packageManager.packageInstaller.abandonSession(sessionId) }
    }

    companion object {
        const val EXTRA_VERSION_CODE = "dev.n8builds.commshub.extra.UPDATE_VERSION_CODE"
        private const val COPY_BUFFER_BYTES = 64 * 1024
    }
}

/** Gets the installer's status for a session and passes it to [AppUpdates]. Not exported. */
class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val versionCode = intent.getIntExtra(UpdateInstaller.EXTRA_VERSION_CODE, 0)
        val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
        val graph = (context.applicationContext as CommsHubApp).graph
        graph.onMain { updates.onInstallStatus(versionCode, status, confirm) }
    }
}
