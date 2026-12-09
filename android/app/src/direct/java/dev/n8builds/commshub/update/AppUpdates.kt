package dev.n8builds.commshub.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.SessionStore
import dev.n8builds.commshub.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** What the home screen's update card shows. */
sealed interface UpdateState {
    /** Nothing newer, or not checked yet: no card. */
    data object None : UpdateState

    sealed interface WithBuild : UpdateState {
        val build: LatestBuild
    }

    /** A newer build is on the server; [partialBytes] are already downloaded (0 for none). */
    data class Available(override val build: LatestBuild, val partialBytes: Long = 0) : WithBuild

    data class Downloading(override val build: LatestBuild, val bytes: Long) : WithBuild

    /** Verified, but Android does not let Comms Hub install apps yet. */
    data class NeedsPermission(override val build: LatestBuild) : WithBuild

    /** Verified and allowed; the owner cancelled Android's confirm screen. */
    data class ReadyToInstall(override val build: LatestBuild) : WithBuild

    /**
     * Handed to Android's installer. [confirm] is Android's confirm screen, still to be shown;
     * [waitingForOwner] is true once it was shown.
     */
    data class Installing(
        override val build: LatestBuild,
        val confirm: Intent? = null,
        val waitingForOwner: Boolean = false,
    ) : WithBuild

    data class Failed(override val build: LatestBuild, val problem: UpdateProblem) : WithBuild
}

/**
 * The in-app updater (the `direct` flavor only; the `store` flavor has a no-op with the same name).
 *
 * - Checks `GET /api/app/latest` when the app opens, and at most once a day while the background
 *   connection runs; never during a call or signed out. No service, alarm or worker of its own: the
 *   daily check is a coroutine delay in the process the background connection already keeps alive.
 * - Offers only a higher versionCode than the installed one.
 * - Downloads to app-private storage when the owner taps Update, resuming a partial file, then checks
 *   size and SHA-256 before anything is installed.
 * - Installs through [UpdateInstaller] (a PackageInstaller session).
 *
 * The rules are in [UpdatePolicy]; this class only wires them to Android.
 */
class AppUpdates(
    context: Context,
    private val scope: CoroutineScope,
    private val sessionStore: SessionStore,
    private val inCall: () -> Boolean,
    private val online: () -> Boolean,
    private val backgroundConnection: StateFlow<Boolean>,
) {
    private val app = context.applicationContext
    private val server = UpdateServer(BuildConfig.HUB_URL)
    private val installer = UpdateInstaller(app)
    private val prefs = app.getSharedPreferences(PREFS_FILE, Context.MODE_PRIVATE)
    private val folder = File(app.filesDir, FOLDER)

    private val _state = MutableStateFlow<UpdateState>(UpdateState.None)
    val state: StateFlow<UpdateState> = _state.asStateFlow()

    private var inForeground = false
    private var checkJob: Job? = null
    private var downloadJob: Job? = null
    private var backgroundJob: Job? = null
    private var sessionId: Int? = null

    /** Last successful check in this process; the app-open check is skipped for a few minutes after. */
    private var lastCheckThisProcess: Long? = null

    /** Last successful check on this phone, kept across restarts, for the once-a-day background check. */
    private var lastCheck: Long?
        get() = prefs.getLong(KEY_LAST_CHECK, 0L).takeIf { it > 0 }
        set(value) = prefs.edit { putLong(KEY_LAST_CHECK, value ?: 0L) }

    private var notifiedVersionCode: Int
        get() = prefs.getInt(KEY_NOTIFIED, 0)
        set(value) = prefs.edit { putInt(KEY_NOTIFIED, value) }

    fun start() {
        createChannel()
        scope.launch { cleanUp(keepVersionCode = null) }
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                inForeground = true
                checkSoon(CheckTrigger.APP_OPENED)
                onReturned()
            }

            override fun onStop(owner: LifecycleOwner) {
                inForeground = false
            }
        })
        scope.launch {
            // A StateFlow only emits changes, so this runs once per start and stop of the service.
            backgroundConnection.collect { running ->
                backgroundJob?.cancel()
                backgroundJob = if (running) scope.launch { checkDaily() } else null
            }
        }
    }

    // region Checking

    private fun checkSoon(trigger: CheckTrigger) {
        if (checkJob?.isActive == true) return
        checkJob = scope.launch { check(trigger) }
    }

    /** Asks the server if the rules allow it now. Returns whether a check ran to an answer. */
    private suspend fun check(trigger: CheckTrigger): Boolean {
        val now = System.currentTimeMillis()
        val last = if (trigger == CheckTrigger.APP_OPENED) lastCheckThisProcess else lastCheck
        val session = sessionStore.load()
        if (!UpdatePolicy.shouldCheck(trigger, last, now, session != null, inCall(), online())) return false
        if (busy()) return false
        val result = server.latest(session!!.token)
        when (result) {
            is LatestResult.Found -> onLatest(UpdatePolicy.offeredUpdate(result.build, BuildConfig.VERSION_CODE))
            LatestResult.NoBuild -> onLatest(null)
            is LatestResult.Failed -> {
                Log.i(TAG, "Update check did not finish: ${result.problem}")
                return false
            }
        }
        lastCheckThisProcess = now
        lastCheck = now
        return true
    }

    /** The background loop: one check a day while the background connection runs. */
    private suspend fun checkDaily() {
        while (true) {
            delay(UpdatePolicy.nextBackgroundCheckDelay(lastCheck, System.currentTimeMillis()))
            if (!check(CheckTrigger.BACKGROUND)) delay(UpdatePolicy.BACKGROUND_RETRY_MILLIS)
        }
    }

    private fun busy(): Boolean = when (_state.value) {
        is UpdateState.Downloading, is UpdateState.Installing -> true
        else -> false
    }

    private suspend fun onLatest(offered: LatestBuild?) {
        if (offered == null) {
            _state.value = UpdateState.None
            cleanUp(keepVersionCode = null)
            return
        }
        val current = _state.value
        if (current !is UpdateState.WithBuild || current.build != offered || current is UpdateState.Failed) {
            _state.value = UpdateState.Available(offered, partialBytes(offered))
        }
        cleanUp(keepVersionCode = offered.versionCode)
        if (UpdatePolicy.shouldNotify(offered, notifiedVersionCode, inForeground)) notify(offered)
        if (offered.versionCode > notifiedVersionCode) notifiedVersionCode = offered.versionCode
    }

    // endregion

    // region Downloading and installing

    /** The Update, Install and Try again buttons. */
    fun update() {
        val build = (_state.value as? UpdateState.WithBuild)?.build ?: return
        if (_state.value is UpdateState.Downloading) return
        if (inCall()) {
            _state.value = UpdateState.Failed(build, UpdateProblem.IN_CALL)
            return
        }
        val session = sessionStore.load() ?: run {
            _state.value = UpdateState.Failed(build, UpdateProblem.SIGNED_OUT)
            return
        }
        downloadJob?.cancel()
        downloadJob = scope.launch {
            val ready = File(folder, UpdatePolicy.apkName(build.versionCode))
            // A file from an earlier run is checked again before it is installed.
            val existing = withContext(Dispatchers.IO) {
                if (ready.exists() && UpdateServer.verify(ready, build) == null) ready else null.also { ready.delete() }
            }
            if (existing != null) {
                afterVerified(build, existing)
                return@launch
            }
            _state.value = UpdateState.Downloading(build, partialBytes(build))
            val result = server.download(
                sessionToken = session.token,
                build = build,
                folder = folder,
                onProgress = { bytes ->
                    _state.update { now ->
                        if (now is UpdateState.Downloading && now.build == build) now.copy(bytes = bytes) else now
                    }
                },
                keepGoing = { !inCall() },
            )
            when (result) {
                is DownloadResult.Verified -> afterVerified(build, result.apk)
                DownloadResult.Stopped -> _state.value = if (inCall()) {
                    UpdateState.Failed(build, UpdateProblem.IN_CALL)
                } else {
                    UpdateState.Available(build, partialBytes(build))
                }
                is DownloadResult.Failed -> _state.value = UpdateState.Failed(build, result.problem)
            }
        }
    }

    /** The Cancel button while downloading: stops and keeps the partial file. */
    fun cancelDownload() {
        val current = _state.value as? UpdateState.Downloading ?: return
        downloadJob?.cancel()
        downloadJob = null
        _state.value = UpdateState.Available(current.build, current.bytes)
    }

    private suspend fun afterVerified(build: LatestBuild, apk: File) {
        if (!installer.allowed()) {
            _state.value = UpdateState.NeedsPermission(build)
            return
        }
        install(build, apk)
    }

    private suspend fun install(build: LatestBuild, apk: File) {
        _state.value = UpdateState.Installing(build)
        sessionId?.let(installer::abandon)
        sessionId = try {
            withContext(Dispatchers.IO) { installer.install(apk, build.versionCode) }
        } catch (e: Exception) {
            // IOException, SecurityException or IllegalStateException from the installer service.
            Log.w(TAG, "Could not start the install", e)
            _state.value = UpdateState.Failed(build, UpdateProblem.INSTALL_FAILED)
            null
        }
    }

    /** The screen came back (from Android's settings or installer): continue where the owner left off. */
    fun onReturned() {
        val current = _state.value
        if (current is UpdateState.NeedsPermission && installer.allowed()) {
            val apk = File(folder, UpdatePolicy.apkName(current.build.versionCode))
            // Set at once: the app coming to the foreground and the screen resuming both call this.
            _state.value = UpdateState.Installing(current.build)
            scope.launch {
                if (withContext(Dispatchers.IO) { UpdateServer.verify(apk, current.build) } == null) {
                    install(current.build, apk)
                } else {
                    _state.value = UpdateState.Available(current.build)
                }
            }
        }
    }

    /** The system screen for "Install unknown apps", for the NeedsPermission card. */
    fun allowInstallsIntent(): Intent = installer.allowSettingsIntent()

    /** The confirm screen was started; the card now waits for the owner. */
    fun onConfirmShown() {
        _state.update { now -> if (now is UpdateState.Installing) now.copy(confirm = null, waitingForOwner = true) else now }
    }

    /** From [UpdateInstallReceiver]. */
    fun onInstallStatus(versionCode: Int, status: Int, confirm: Intent?) {
        val current = _state.value as? UpdateState.WithBuild ?: return
        if (current.build.versionCode != versionCode) return
        when (val outcome = UpdatePolicy.installOutcome(status)) {
            // Android replaces the app and ends this process; the next start deletes the APK.
            InstallOutcome.Installed -> _state.value = UpdateState.None
            InstallOutcome.NeedsConfirmation -> _state.value = if (confirm != null) {
                UpdateState.Installing(current.build, confirm = confirm)
            } else {
                UpdateState.Failed(current.build, UpdateProblem.INSTALL_FAILED)
            }
            InstallOutcome.Cancelled -> _state.value = UpdateState.ReadyToInstall(current.build)
            is InstallOutcome.Failed -> {
                if (outcome.problem == UpdateProblem.WRONG_HASH) {
                    scope.launch(Dispatchers.IO) { File(folder, UpdatePolicy.apkName(versionCode)).delete() }
                }
                _state.value = UpdateState.Failed(current.build, outcome.problem)
            }
        }
    }

    // endregion

    // region Files and notification

    private suspend fun partialBytes(build: LatestBuild): Long = withContext(Dispatchers.IO) {
        val part = File(folder, UpdatePolicy.partName(build.versionCode))
        UpdatePolicy.resumeFrom(if (part.exists()) part.length() else 0, build.sizeBytes)
    }

    /** Deletes old APKs: on start (anything not newer than the installed app) and when the offer changes. */
    private suspend fun cleanUp(keepVersionCode: Int?) = withContext(Dispatchers.IO) {
        val names = folder.list()?.toList().orEmpty()
        UpdatePolicy.filesToDelete(names, BuildConfig.VERSION_CODE, keepVersionCode).forEach { File(folder, it).delete() }
    }

    private fun createChannel() {
        val channel = NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName(app.getString(R.string.update_channel_name))
            .setDescription(app.getString(R.string.update_channel_description))
            .setSound(null, null)
            .setVibrationEnabled(false)
            .setShowBadge(false)
            .build()
        NotificationManagerCompat.from(app).createNotificationChannel(channel)
    }

    private fun notify(build: LatestBuild) {
        val manager = NotificationManagerCompat.from(app)
        if (!manager.areNotificationsEnabled()) return
        val open = PendingIntent.getActivity(
            app,
            REQUEST_OPEN,
            Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_update)
            .setColor(ContextCompat.getColor(app, R.color.brand))
            .setContentTitle(app.getString(R.string.update_notification_title, build.versionName))
            .setContentText(app.getString(R.string.update_notification_text, UpdatePolicy.sizeLabel(build.sizeBytes)))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            manager.notify(NOTIFICATION_ID, notification)
        } catch (e: SecurityException) {
            Log.w(TAG, "Notifications are not allowed", e)
        }
    }

    // endregion

    private companion object {
        const val TAG = "AppUpdates"
        const val PREFS_FILE = "commshub_updates"
        const val KEY_LAST_CHECK = "last_check"
        const val KEY_NOTIFIED = "notified_version_code"

        /** In app-private storage (`files/updates`); no other app can read it. */
        const val FOLDER = "updates"
        const val CHANNEL = "app_updates_v1"
        const val NOTIFICATION_ID = 3001
        const val REQUEST_OPEN = 30
    }
}
