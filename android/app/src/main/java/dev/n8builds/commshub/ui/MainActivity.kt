package dev.n8builds.commshub.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.core.app.ActivityCompat
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.call.CallController
import dev.n8builds.commshub.system.DeviceReadiness
import dev.n8builds.commshub.system.Fix
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.call.CallActivity
import dev.n8builds.commshub.ui.contacts.ContactsRoute
import dev.n8builds.commshub.ui.home.HomeScreen
import dev.n8builds.commshub.ui.home.HomeStatusResolver
import dev.n8builds.commshub.ui.history.CallHistoryRoute
import dev.n8builds.commshub.ui.home.rememberSnackbarHostState
import dev.n8builds.commshub.ui.setup.SetupScreen
import dev.n8builds.commshub.ui.signin.SignInScreen
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import dev.n8builds.commshub.ui.voicemail.VoicemailRoute
import dev.n8builds.commshub.update.UpdateRow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private val graph get() = (application as CommsHubApp).graph
    private val readiness by lazy { DeviceReadiness(this) }

    /** A number handed in by "Call back" on a missed-call notification. */
    private val pendingDial = MutableStateFlow<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        readDialExtra(intent)
        setContent {
            CommsHubTheme {
                val signedIn by graph.signedIn.collectAsStateWithLifecycle()
                if (signedIn) MainContent() else SignInScreen()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readDialExtra(intent)
    }

    private fun readDialExtra(intent: Intent?) {
        intent?.getStringExtra(EXTRA_DIAL_NUMBER)?.let { pendingDial.value = it }
    }

    @Composable
    private fun MainContent() {
        val status by graph.session.status.collectAsStateWithLifecycle()
        val call by graph.callController.state.collectAsStateWithLifecycle()
        val stayConnected by graph.stayConnected.collectAsStateWithLifecycle()
        val backgroundConnection by graph.backgroundConnection.collectAsStateWithLifecycle()
        val handedNumber by pendingDial.collectAsStateWithLifecycle()
        var showSetup by rememberSaveable { mutableStateOf(false) }
        var dialed by rememberSaveable { mutableStateOf("") }
        var showCalls by rememberSaveable { mutableStateOf(false) }
        var showVoicemail by rememberSaveable { mutableStateOf(false) }
        var showContacts by rememberSaveable { mutableStateOf(false) }
        var requirements by remember { mutableStateOf(readiness.check()) }
        val snackbar = rememberSnackbarHostState()
        val scope = rememberCoroutineScope()

        LaunchedEffect(handedNumber) {
            handedNumber?.let {
                dialed = it
                pendingDial.value = null
                showSetup = false
            }
        }

        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { requirements = readiness.check() }

        fun placeCall() {
            scope.launch {
                // The home screen can show "ready" while the socket login is still running;
                // an outgoing call waits for it (and starts it if the app was idle).
                if (!graph.awaitConnected()) {
                    snackbar.showSnackbar("Not connected to Telnyx yet")
                    return@launch
                }
                when (val result = graph.callController.placeCall(dialed)) {
                    CallController.PlaceCallResult.Started -> {
                        dialed = ""
                        startActivity(Intent(this@MainActivity, CallActivity::class.java))
                    }
                    is CallController.PlaceCallResult.Refused -> snackbar.showSnackbar(result.reason)
                }
            }
        }

        val micForCall = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            requirements = readiness.check()
            if (granted) placeCall()
        }
        val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            requirements = readiness.check()
        }

        fun fix(state: RequirementState) {
            when (val fix = state.fix) {
                is Fix.Permission -> {
                    if (permissionPermanentlyDenied(fix.permission)) {
                        openSettings(readiness.appDetailsSettings())
                    } else {
                        markAsked(fix.permission)
                        permissionLauncher.launch(fix.permission)
                    }
                }
                is Fix.Settings -> openSettings(fix.intent)
            }
        }

        BackHandler(enabled = showSetup) { showSetup = false }

        if (showVoicemail) {
            VoicemailRoute(
                graph = graph,
                onClose = { showVoicemail = false },
                onCallBack = { number ->
                    dialed = number
                    showVoicemail = false
                },
            )
        } else if (showContacts) {
            ContactsRoute(
                graph = graph,
                onClose = { showContacts = false },
                onCallBack = { number ->
                    dialed = number
                    showContacts = false
                },
            )
        } else if (showCalls) {
            CallHistoryRoute(
                graph = graph,
                onClose = { showCalls = false },
                // "Call back" puts the number on the dial pad; the owner taps Call there.
                onCallBack = { number ->
                    dialed = number
                    showCalls = false
                },
            )
        } else if (showSetup) {
            SetupScreen(
                requirements = requirements,
                pushConfigured = BuildConfig.PUSH_CONFIGURED,
                stayConnected = stayConnected,
                onStayConnectedChange = graph::setStayConnected,
                account = graph.sessionStore.load(),
                onFix = ::fix,
                onSignOut = {
                    showSetup = false
                    graph.signOut()
                },
                onBack = { showSetup = false },
            )
        } else {
            val missing = requirements.count { !it.satisfied && !it.optional } + if (BuildConfig.PUSH_CONFIGURED) 0 else 1
            val homeStatus = HomeStatusResolver.resolve(
                registration = status,
                pushConfigured = BuildConfig.PUSH_CONFIGURED,
                hasPushToken = !graph.sessionStore.fcmToken.isNullOrEmpty(),
                notificationsAllowed = requirements.firstOrNull { it.requirement == Requirement.NOTIFICATIONS }?.satisfied ?: true,
                backgroundConnection = backgroundConnection,
            )
            HomeScreen(
                status = homeStatus,
                callerIdNumber = graph.sessionStore.load()?.businessNumber,
                activeCall = call,
                setupItemsMissing = missing,
                dialed = dialed,
                onDialedChange = { dialed = it },
                onCall = {
                    if (readiness.microphoneAllowed()) {
                        placeCall()
                    } else {
                        markAsked(Manifest.permission.RECORD_AUDIO)
                        micForCall.launch(Manifest.permission.RECORD_AUDIO)
                    }
                },
                onRetry = graph::reconnect,
                onOpenSetup = { showSetup = true },
                onOpenCalls = { showCalls = true },
                onOpenVoicemail = { showVoicemail = true },
                onOpenContacts = { showContacts = true },
                onReturnToCall = { startActivity(Intent(this, CallActivity::class.java)) },
                snackbarHostState = snackbar,
                updateRow = { UpdateRow(graph.updates) },
            )
        }
    }

    // The battery request is the documented path for VoIP apps; see DeviceReadiness.
    @SuppressLint("BatteryLife")
    private fun openSettings(intent: Intent) {
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            // Some phones lack the direct screen; the general one always exists.
            val fallback = if (intent.action == Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS) {
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            } else {
                readiness.appDetailsSettings()
            }
            startActivity(fallback)
        }
    }

    /**
     * Android only shows a permission dialog twice; after that the request fails
     * silently and the user must use system settings. We remember having asked.
     */
    private fun permissionPermanentlyDenied(permission: String): Boolean =
        wasAsked(permission) && !ActivityCompat.shouldShowRequestPermissionRationale(this, permission)

    private fun wasAsked(permission: String) = askedPrefs.getBoolean(permission, false)

    private fun markAsked(permission: String) {
        askedPrefs.edit { putBoolean(permission, true) }
    }

    private val askedPrefs by lazy { getSharedPreferences("permission_requests", MODE_PRIVATE) }

    companion object {
        const val EXTRA_DIAL_NUMBER = "dev.n8builds.commshub.extra.DIAL_NUMBER"
    }
}
