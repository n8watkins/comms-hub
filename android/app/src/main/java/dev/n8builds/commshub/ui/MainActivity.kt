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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.foundation.lazy.rememberLazyListState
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
import dev.n8builds.commshub.notify.NotificationOpensEffect
import dev.n8builds.commshub.system.DeviceReadiness
import dev.n8builds.commshub.system.Fix
import dev.n8builds.commshub.system.Requirement
import dev.n8builds.commshub.system.RequirementState
import dev.n8builds.commshub.ui.call.CallActivity
import dev.n8builds.commshub.data.FromLine
import dev.n8builds.commshub.data.LineFilter
import dev.n8builds.commshub.ui.components.LineSwitcher
import dev.n8builds.commshub.ui.components.LineSwitcherMode
import dev.n8builds.commshub.ui.components.LocalLines
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.dialer.LocalStartCallOnLine
import dev.n8builds.commshub.ui.dialer.rememberStartCall
import dev.n8builds.commshub.ui.home.CallsHeader
import dev.n8builds.commshub.ui.hours.HoursStatusLine
import dev.n8builds.commshub.ui.hours.rememberHoursController
import dev.n8builds.commshub.ui.keypad.KeypadScreen
import dev.n8builds.commshub.ui.launch.AppRequest
import dev.n8builds.commshub.ui.launch.InAppRequests
import dev.n8builds.commshub.ui.launch.RequestTrampolineActivity
import dev.n8builds.commshub.ui.keypad.KeypadSuggestions
import dev.n8builds.commshub.ui.keypad.rememberRecentCalls
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.home.HomeStatusResolver
import dev.n8builds.commshub.ui.history.CallHistoryRoute
import dev.n8builds.commshub.ui.history.CallListLoader
import dev.n8builds.commshub.ui.meetings.MeetingsLoader
import dev.n8builds.commshub.ui.home.rememberSnackbarHostState
import dev.n8builds.commshub.ui.settings.SettingsActions
import dev.n8builds.commshub.ui.settings.SettingsCategory
import dev.n8builds.commshub.ui.settings.SettingsRoute
import dev.n8builds.commshub.ui.settings.SettingsSummary
import dev.n8builds.commshub.ui.signin.SignInScreen
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import dev.n8builds.commshub.ui.messages.MessagesRoute
import dev.n8builds.commshub.ui.meetings.MeetingsRoute
import dev.n8builds.commshub.ui.people.LocalOpenPerson
import dev.n8builds.commshub.ui.people.PersonRoute
import dev.n8builds.commshub.ui.texts.ConversationsLoader
import dev.n8builds.commshub.notify.OpenTarget
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import dev.n8builds.commshub.update.UpdateRow
import kotlinx.coroutines.flow.MutableStateFlow

class MainActivity : ComponentActivity() {

    private val graph get() = (application as CommsHubApp).graph
    private val readiness by lazy { DeviceReadiness(this) }

    /** A number handed in by "Call back" on a missed-call notification, or [StartCall.intent]. */
    private val pendingDial = MutableStateFlow<AppRequest.Dial?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        takeInAppRequest()
        setContent {
            CommsHubTheme {
                val signedIn by graph.signedIn.collectAsStateWithLifecycle()
                if (signedIn) MainContent() else SignInScreen()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeInAppRequest()
    }

    /**
     * This activity is exported (it is the launcher), so it never acts on its intent's extras: any app could set
     * them. A request (call or fill in a number, open a notification's screen) arrives only from the app's own
     * [RequestTrampolineActivity], through [InAppRequests], and is taken once: a rotation or a return from the call
     * screen finds nothing to repeat.
     */
    private fun takeInAppRequest() {
        when (val request = InAppRequests.take()) {
            is AppRequest.Dial -> pendingDial.value = request
            is AppRequest.Open -> graph.notificationOpens.open(request.target)
            null -> Unit
        }
    }

    @Composable
    private fun MainContent() {
        val status by graph.session.status.collectAsStateWithLifecycle()
        val call by graph.callController.state.collectAsStateWithLifecycle()
        val backgroundConnection by graph.backgroundConnection.collectAsStateWithLifecycle()
        val handedNumber by pendingDial.collectAsStateWithLifecycle()
        var showSetup by rememberSaveable { mutableStateOf(false) }
        // Which Settings screen is open: null is the list of categories.
        var settingsPage by rememberSaveable { mutableStateOf<SettingsCategory?>(null) }
        fun openSettings(at: SettingsCategory?) {
            settingsPage = at
            showSetup = true
        }
        var dialed by rememberSaveable { mutableStateOf("") }
        var tab by rememberSaveable { mutableStateOf(MainTab.CALLS) }
        var requirements by remember { mutableStateOf(readiness.check()) }
        val snackbar = rememberSnackbarHostState()

        // Each tab's loaded list and scroll position live here, above the tab switch, so changing tabs does not
        // reload a list or send it back to the top. A tab refreshes quietly when it is shown again.
        val tabScope = rememberCoroutineScope()
        val callsLoader = remember {
            CallListLoader(tabScope, graph.callHistoryApi, graph.callListCache, { graph.sessionStore.load() }, graph::sessionRevokedByServer)
        }
        val messagesLoader = remember {
            CallListLoader(tabScope, graph.messagesApi, graph.messagesListCache, { graph.sessionStore.load() }, graph::sessionRevokedByServer)
        }
        val meetingsLoader = remember {
            MeetingsLoader(tabScope, graph.meetingsApi, graph.meetingChangesApi, { graph.sessionStore.load() }, graph::sessionRevokedByServer)
        }
        // Texting is asked for only while the server has it on: the loader exists, but MessagesRoute gets it only then.
        val conversationsLoader = remember {
            ConversationsLoader(tabScope, graph.textingApi, { graph.sessionStore.load() }, graph::sessionRevokedByServer, graph.features::textingSwitchedOff)
        }
        val features by graph.features.features.collectAsStateWithLifecycle()
        // The person screen opens over the tabs, so what was open under it (a call, a search) is still there on Back.
        var personNumber by rememberSaveable { mutableStateOf<String?>(null) }
        val openPerson: ((String) -> Unit)? = if (features.history) ({ number -> personNumber = number }) else null
        LaunchedEffect(features.history) { if (!features.history) personNumber = null }
        val opening by graph.notificationOpens.pending.collectAsStateWithLifecycle()
        LaunchedEffect(opening, features.history) {
            val target = opening as? OpenTarget.Texts ?: return@LaunchedEffect
            val number = target.number ?: return@LaunchedEffect
            showSetup = false
            if (features.history) personNumber = number
            graph.notificationOpens.consume(target)
        }
        val hoursController = rememberHoursController(graph)
        val callsListState = rememberLazyListState()
        val messagesListState = rememberLazyListState()
        val meetingsListState = rememberLazyListState()

        // The one way every screen starts a call (dial pad, Call back, contacts): checks the number,
        // hands emergency numbers to the phone's dialer, asks for the microphone, then opens the call.
        val startCallOnLine = rememberStartCall(
            graph = graph,
            snackbar = snackbar,
            onAskingMicrophone = { markAsked(Manifest.permission.RECORD_AUDIO) },
            onStarted = { number ->
                requirements = readiness.check()
                if (number == dialed) dialed = ""
            },
        )
        // Without a line named, a call goes out on the "From" picker's line.
        val startCall: (String) -> Unit = remember(startCallOnLine) { { number -> startCallOnLine(number, null) } }
        val lines by graph.lineDirectory.lines.collectAsStateWithLifecycle()
        val pickedLine by graph.lineDirectory.picked.collectAsStateWithLifecycle()
        val filteredLine by graph.lineDirectory.filter.collectAsStateWithLifecycle()
        // The keypad's "From" line, and the line Calls and Messages are narrowed to (null: all lines); both are remembered
        // across restarts, and a remembered line that is gone falls back to the default line and to All.
        val fromLine = remember(lines, pickedLine) { FromLine.selected(lines, pickedLine) }
        val lineFilter = remember(lines, filteredLine) { LineFilter.effective(lines, filteredLine) }

        LaunchedEffect(handedNumber) {
            handedNumber?.let {
                pendingDial.value = null
                showSetup = false
                if (it.place) {
                    startCall(it.number)
                } else {
                    // A number handed in without placing the call fills the keypad.
                    dialed = it.number
                    tab = MainTab.KEYPAD
                }
            }
        }

        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { requirements = readiness.check() }
        // A tapped message or meeting notification opens its tab; the tab opens the item. The badges are the server's counts.
        NotificationOpensEffect(graph.notificationOpens) { showSetup = false; tab = it }
        val badges by graph.unreadCounts.collectAsStateWithLifecycle()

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
        // Back from another tab goes to Calls first; from Calls it leaves the app. An open call or
        // contact closes first, because its own handler is registered later.
        BackHandler(enabled = !showSetup && tab != MainTab.CALLS) { tab = MainTab.CALLS }

        // Screens reach the same starter through LocalStartCall (for example the contacts list).
        CompositionLocalProvider(
            LocalStartCall provides startCall,
            LocalStartCallOnLine provides startCallOnLine,
            LocalLines provides lines,
            LocalOpenPerson provides openPerson,
        ) {
            val missing = SettingsSummary.needsAttention(requirements, BuildConfig.PUSH_CONFIGURED)
            if (showSetup) {
                SettingsRoute(
                    graph = graph,
                    requirements = requirements,
                    hoursController = hoursController,
                    page = settingsPage,
                    onPageChange = { settingsPage = it },
                    actions = SettingsActions(
                        onFix = ::fix,
                        onStayConnectedChange = graph::setStayConnected,
                        onSignOut = {
                            showSetup = false
                            graph.signOut()
                        },
                    ),
                    onClose = { showSetup = false },
                )
            } else Box(modifier = Modifier.fillMaxSize()) {
                val person = personNumber
                // While a person is open the tabs stay composed under it, hidden from TalkBack and touch.
                Box(modifier = Modifier.fillMaxSize().then(if (person != null) Modifier.clearAndSetSemantics {} else Modifier)) {
                    val chrome = TabChrome.standard(
                        selected = tab,
                        onSelect = { tab = it },
                        setupItemsMissing = missing,
                        onOpenSetup = { openSettings(null) },
                        activeCall = call,
                        onReturnToCall = { startActivity(Intent(this@MainActivity, CallActivity::class.java)) },
                        snackbarHostState = snackbar,
                        badges = badges,
                        texting = features.texting,
                        topBarActions = {
                            when (tab) {
                                MainTab.KEYPAD -> LineSwitcher(
                                    lines = lines,
                                    selectedId = fromLine?.id,
                                    mode = LineSwitcherMode.FROM,
                                    onSelect = { id -> if (id != null) graph.lineDirectory.pick(id) },
                                )
                                MainTab.CALLS, MainTab.MESSAGES -> LineSwitcher(
                                    lines = lines,
                                    selectedId = lineFilter,
                                    mode = LineSwitcherMode.FILTER,
                                    onSelect = graph.lineDirectory::setFilter,
                                )
                                MainTab.MEETINGS -> Unit
                            }
                        },
                    )
                    when (tab) {
                        MainTab.CALLS -> {
                            val homeStatus = HomeStatusResolver.resolve(
                                registration = status,
                                pushConfigured = BuildConfig.PUSH_CONFIGURED,
                                hasPushToken = !graph.sessionStore.fcmToken.isNullOrEmpty(),
                                notificationsAllowed = requirements.firstOrNull { it.requirement == Requirement.NOTIFICATIONS }?.satisfied ?: true,
                                backgroundConnection = backgroundConnection,
                            )
                            CallHistoryRoute(
                                graph = graph,
                                chrome = chrome,
                                loader = callsLoader,
                                listState = callsListState,
                                header = {
                                    CallsHeader(
                                        status = homeStatus,
                                        callerIdNumber = graph.sessionStore.load()?.businessNumber,
                                        setupItemsMissing = missing,
                                        onRetry = graph::reconnect,
                                        // The "Fix" card opens the permission checks; the hours line opens the Hours editor.
                                        onOpenSetup = { openSettings(SettingsCategory.PHONE_SETUP) },
                                        updateRow = { UpdateRow(graph.updates) },
                                        hoursRow = { HoursStatusLine(hoursController, onOpen = { openSettings(SettingsCategory.HOURS) }) },
                                    )
                                },
                                // "Call back" calls the number at once, from the business number.
                                onCallBack = startCall,
                                lineFilter = lineFilter,
                            )
                        }
                        MainTab.MESSAGES -> MessagesRoute(
                            graph = graph,
                            chrome = chrome,
                            loader = messagesLoader,
                            listState = messagesListState,
                            onCallBack = startCall,
                            conversations = conversationsLoader.takeIf { features.texting },
                            lineFilter = lineFilter,
                        )
                        MainTab.MEETINGS -> MeetingsRoute(graph = graph, chrome = chrome, loader = meetingsLoader, listState = meetingsListState, onCallBack = startCall)
                        MainTab.KEYPAD -> {
                            val recent = rememberRecentCalls(graph)
                            KeypadScreen(
                                chrome = chrome,
                                callerIdNumber = graph.sessionStore.load()?.businessNumber,
                                dialed = dialed,
                                onDialedChange = { dialed = it },
                                onCall = { startCall(dialed) },
                                lines = lines,
                                suggestions = remember(recent, dialed) { KeypadSuggestions.from(recent, dialed) },
                            )
                        }
                    }
                }
                if (person != null) {
                    PersonRoute(
                        graph = graph,
                        number = person,
                        onClose = {
                            personNumber = null
                            // The person's texts may have been read: the Messages list and its dots follow.
                            if (features.texting) conversationsLoader.markRead(person)
                        },
                        onCallBack = startCall,
                    )
                }
            }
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
}
