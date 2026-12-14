package dev.n8builds.commshub

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.core.telecom.CallsManager
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dev.n8builds.commshub.auth.GoogleSignIn
import dev.n8builds.commshub.auth.GoogleSignInResult
import dev.n8builds.commshub.auth.SignInProblem
import dev.n8builds.commshub.call.AndroidRingEnvironment
import dev.n8builds.commshub.call.AndroidRingOutputs
import dev.n8builds.commshub.call.AndroidSurfaceConditions
import dev.n8builds.commshub.call.AppAudioMode
import dev.n8builds.commshub.call.CallController
import dev.n8builds.commshub.call.CallNotifications
import dev.n8builds.commshub.call.CallScreenState
import dev.n8builds.commshub.call.IncomingSurface
import dev.n8builds.commshub.call.IncomingSurfaces
import dev.n8builds.commshub.call.RingingController
import dev.n8builds.commshub.call.RingtoneChoice
import dev.n8builds.commshub.call.TestRing
import dev.n8builds.commshub.data.RingtoneSetting
import dev.n8builds.commshub.connection.ConnectionPolicy
import dev.n8builds.commshub.connection.ReconnectBackoff
import dev.n8builds.commshub.connection.StayConnectedService
import dev.n8builds.commshub.data.AppSettings
import dev.n8builds.commshub.data.CallHistoryApi
import dev.n8builds.commshub.data.HttpMeetingChangesApi
import dev.n8builds.commshub.data.HttpMeetingsApi
import dev.n8builds.commshub.data.HttpRingHoursApi
import dev.n8builds.commshub.data.RingHoursApi
import dev.n8builds.commshub.data.MeetingChangesApi
import dev.n8builds.commshub.data.MeetingsApi
import dev.n8builds.commshub.data.BlockListApi
import dev.n8builds.commshub.data.CallListCache
import dev.n8builds.commshub.data.ContactsApi
import dev.n8builds.commshub.data.HttpBlockListApi
import dev.n8builds.commshub.data.HttpContactsApi
import dev.n8builds.commshub.ui.search.HttpSearchApi
import dev.n8builds.commshub.ui.search.SearchApi
import dev.n8builds.commshub.data.KeystoreSecretCipher
import dev.n8builds.commshub.data.SessionStore
import dev.n8builds.commshub.data.HttpCallHistoryApi
import dev.n8builds.commshub.data.SharedPreferencesStore
import dev.n8builds.commshub.data.HttpStatusApi
import dev.n8builds.commshub.data.HttpTextingApi
import dev.n8builds.commshub.data.ServerFeatures
import dev.n8builds.commshub.data.ServerFeaturesStore
import dev.n8builds.commshub.data.TextingApi
import dev.n8builds.commshub.data.TextingErrors
import dev.n8builds.commshub.notify.TextContent
import dev.n8builds.commshub.ui.texts.TextDrafts
import dev.n8builds.commshub.ui.texts.TextOutbox
import dev.n8builds.commshub.data.HttpLinesApi
import dev.n8builds.commshub.data.HttpRingingApi
import dev.n8builds.commshub.data.LineDirectory
import dev.n8builds.commshub.data.LineInfo
import dev.n8builds.commshub.data.LineVisibility
import dev.n8builds.commshub.data.RingingApi
import dev.n8builds.commshub.hub.CallingTokens
import dev.n8builds.commshub.hub.HttpHubApi
import dev.n8builds.commshub.hub.HubApi
import dev.n8builds.commshub.hub.HubResult
import dev.n8builds.commshub.notify.DecisionObservingMeetingsApi
import dev.n8builds.commshub.notify.HoldContent
import dev.n8builds.commshub.notify.HttpCountsApi
import dev.n8builds.commshub.notify.HttpPushTokenApi
import dev.n8builds.commshub.notify.HubNotifications
import dev.n8builds.commshub.notify.HubPush
import dev.n8builds.commshub.notify.HubPushHandler
import dev.n8builds.commshub.notify.MessageContent
import dev.n8builds.commshub.notify.NotificationDecisions
import dev.n8builds.commshub.notify.NotificationOpens
import dev.n8builds.commshub.notify.PushRegistration
import dev.n8builds.commshub.notify.ReadObservingCallHistoryApi
import dev.n8builds.commshub.notify.UnreadCounts
import dev.n8builds.commshub.notify.UnreadCountsStore
import dev.n8builds.commshub.push.FirebasePushTokens
import dev.n8builds.commshub.system.NetworkMonitor
import dev.n8builds.commshub.telnyx.RegistrationStatus
import dev.n8builds.commshub.telnyx.TelnyxSession
import dev.n8builds.commshub.update.AppUpdates
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.random.Random

/**
 * The app's objects, created once per process, and the rules that tie them together.
 *
 * Connection policy ([ConnectionPolicy]): there is one socket, owned by [TelnyxSession].
 * - Signed in with "Stay connected in the background" on: [StayConnectedService] keeps the app
 *   running and the socket stays up while the app is closed; it starts again after a restart
 *   or an update. Push stays registered as the backup for when the socket is down.
 * - Switched off: the app holds the socket only while it is on screen or in a call, and
 *   Telnyx sends calls to the closed app as a push.
 * - While the socket is wanted and the login failed, the app retries with a growing,
 *   capped wait ([ReconnectBackoff]), and at once when the network comes back.
 *
 * Sign-in: the owner signs in with Google; the Comms Hub server checks the account and gives
 * this phone a session. Every Telnyx login uses a short-lived login token from the server
 * ([CallingTokens]); the phone never holds a SIP password.
 */
class AppGraph(private val context: Context) {

    /** Main-thread scope for the whole process. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val sessionStore = SessionStore(KeystoreSecretCipher(), SharedPreferencesStore(context))
    private val settings = AppSettings(SharedPreferencesStore(context, SETTINGS_FILE))
    val notifications = CallNotifications(context)
    private val network = NetworkMonitor(context)

    private val api: HubApi = HttpHubApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    private val google = GoogleSignIn(BuildConfig.GOOGLE_SERVER_CLIENT_ID)
    val callingTokens = CallingTokens(sessionStore, api, onSessionRevoked = { onMain { onSessionRevoked() } })

    /** Message, voicemail and meeting-hold notifications, where a tap on one leads, and the tab badges' counts. */
    val hubNotifications = HubNotifications(context)
    val notificationOpens = NotificationOpens()
    private val unread = UnreadCountsStore(scope, HttpCountsApi(BuildConfig.HUB_URL, isOnline = { network.online.value }), { sessionStore.load() }, ::sessionRevokedByServer)
    val unreadCounts: StateFlow<UnreadCounts> get() = unread.counts

    /**
     * The call history routes, and the encrypted copy of the last list. Opened screens use them; nothing here loads by itself.
     * Opening a call (from any list) takes its notification away and asks for the badges again; so does deciding a hold.
     * The notification is cancelled at once, on the caller's thread, so a Confirm from the notification can post its
     * outcome right after without a late cancel removing it.
     */
    val callHistoryApi: CallHistoryApi = ReadObservingCallHistoryApi(HttpCallHistoryApi(BuildConfig.HUB_URL, isOnline = { network.online.value }), ::onMessageRead)
    val meetingsApi: MeetingsApi = DecisionObservingMeetingsApi(HttpMeetingsApi(BuildConfig.HUB_URL, isOnline = { network.online.value })) { id, result ->
        if (NotificationDecisions.settlesHold(result)) hubNotifications.cancelHold(id)
        onMain { unread.refresh() }
    }
    /** Cancel and reschedule for a confirmed meeting. The server tells nobody, so nothing here notifies anyone. */
    val meetingChangesApi: MeetingChangesApi = HttpMeetingChangesApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    /** The ringing hours (Settings, Hours) and the Calls tab's line about them. */
    val ringHoursApi: RingHoursApi = HttpRingHoursApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    val callListCache = CallListCache(KeystoreSecretCipher(), SharedPreferencesStore(context, CALL_CACHE_FILE))

    /** The Messages list (the same history, filtered on the server) with its own encrypted copy, the contacts and the block list. */
    val messagesApi: CallHistoryApi = ReadObservingCallHistoryApi(
        HttpCallHistoryApi(BuildConfig.HUB_URL, isOnline = { network.online.value }, filter = "messages"),
        ::onMessageRead,
    )
    val messagesListCache = CallListCache(KeystoreSecretCipher(), SharedPreferencesStore(context, CALL_CACHE_FILE), CallListCache.MESSAGES_KEY)

    /** The copy the old Voicemail tab kept; only ever deleted now. */
    private val legacyVoicemailCache = CallListCache(KeystoreSecretCipher(), SharedPreferencesStore(context, CALL_CACHE_FILE), CallListCache.VOICEMAIL_KEY)
    val searchApi: SearchApi = HttpSearchApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    val contactsApi: ContactsApi = HttpContactsApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    val blockListApi: BlockListApi = HttpBlockListApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    val blockedNumbersApi: dev.n8builds.commshub.data.BlockedNumbersApi = dev.n8builds.commshub.data.HttpBlockedNumbersApi(BuildConfig.HUB_URL, isOnline = { network.online.value })
    val saveContactApi: dev.n8builds.commshub.data.SaveContactApi = dev.n8builds.commshub.data.HttpSaveContactApi(BuildConfig.HUB_URL, isOnline = { network.online.value })

    /** Retention, storage use and "delete this person's data" (Settings, Data and storage; the person screen). */
    val dataStorageApi: dev.n8builds.commshub.data.DataStorageApi = dev.n8builds.commshub.data.HttpDataStorageApi(BuildConfig.HUB_URL, isOnline = { network.online.value })

    /**
     * What the server offers beyond calls (`GET /api/status`): texting, and the person history. Every texting screen,
     * button, badge and request waits for [ServerFeatures.texting]; the person history's ways in wait for
     * [ServerFeatures.history] (see android/README.md, "Person history and texting").
     */
    val features = ServerFeaturesStore(
        scope,
        HttpStatusApi(BuildConfig.HUB_URL, isOnline = { network.online.value }),
        { sessionStore.load() },
        ::sessionRevokedByServer,
        SharedPreferencesStore(context, SETTINGS_FILE),
    )
    val textingApi: TextingApi = HttpTextingApi(BuildConfig.HUB_URL, isOnline = { network.online.value })

    /** Texts on their way from this phone, and the unsent words per conversation; both in memory only. */
    val outbox = TextOutbox(scope, textingApi, { sessionStore.load() }, ::sessionRevokedByServer, onTextingOff = { onMain { features.textingSwitchedOff() } })
    val drafts = TextDrafts()

    private val pushTokens = FirebasePushTokens(sessionStore)

    /** The same FCM id Telnyx gets, registered with the Worker for message and meeting notifications. */
    private val pushRegistration = PushRegistration(
        api = HttpPushTokenApi(BuildConfig.HUB_URL, isOnline = { network.online.value }),
        store = SharedPreferencesStore(context, NOTIFY_FILE),
        session = { sessionStore.load() },
        currentToken = { pushTokens.currentToken() },
        onSessionRevoked = ::sessionRevokedByServer,
    )
    private val hubPushes = HubPushHandler(
        session = { sessionStore.load() },
        notificationsAllowed = hubNotifications::canNotify,
        callDetail = callHistoryApi::detail,
        upcoming = meetingsApi::upcoming,
        post = object : HubPushHandler.Poster {
            override fun message(content: MessageContent) = hubNotifications.showMessage(content)
            override fun hold(content: HoldContent) = hubNotifications.showHold(content)
            override fun text(content: TextContent) = hubNotifications.showText(content)
        },
        onSessionRevoked = ::sessionRevokedByServer,
        // A text push means the server has texting on; an app that last heard "off" asks the status again first.
        textingOn = { features.features.value.texting || features.refreshNow().texting },
        text = { session, id ->
            textingApi.text(session, id).also { result ->
                if (result is HubResult.Failed && TextingErrors.isTextingOff(result.error)) onMain { features.textingSwitchedOff() }
            }
        },
        nameFor = { session, number ->
            when (val result = textingApi.conversation(session, number, cursor = null, limit = 1)) {
                is HubResult.Ok -> HubResult.Ok(result.value.conversation.name)
                is HubResult.Failed -> result
            }
        },
    )
    /** The business lines (`GET /api/lines`) and the "From" pick; with one line nothing about lines shows. */
    val lineDirectory = LineDirectory(
        HttpLinesApi(BuildConfig.HUB_URL, isOnline = { network.online.value }),
        KeystoreSecretCipher(),
        SharedPreferencesStore(context, CALL_CACHE_FILE),
    )
    private val ringingApi: RingingApi = HttpRingingApi(BuildConfig.HUB_URL, isOnline = { network.online.value })

    init {
        // A notification names its line only while the account has two or more lines (LineVisibility).
        val shownLine: (String?) -> LineInfo? = { id ->
            lineDirectory.line(id).takeIf { it != null && LineVisibility.show(it, lineDirectory.lines.value) }
        }
        notifications.lineFor = shownLine
        hubNotifications.lineFor = shownLine
    }

    val session = TelnyxSession(
        context = context,
        scope = scope,
        pushTokens = pushTokens,
        logins = callingTokens,
        callerId = { sessionStore.load()?.businessNumber },
    )

    private val callsManager = CallsManager(context).also { manager ->
        try {
            manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE)
        } catch (e: RuntimeException) {
            Log.e(TAG, "Could not register with Android Telecom", e)
        }
    }

    /** The ringtone chosen in Settings, and the app's own ringer (sound and vibration of a ringing call). */
    val ringtones = RingtoneChoice(context, RingtoneSetting(SharedPreferencesStore(context, SETTINGS_FILE)))
    private val ringEnvironment = AndroidRingEnvironment(context)
    val ringing = RingingController(AndroidRingOutputs(context, ringtones), ringEnvironment::decide, scope)

    /** Whether the app is on screen, the lock screen and the permissions: where a ringing call shows. */
    private val surfaceConditions = AndroidSurfaceConditions(context, notifications)

    val callController = CallController(
        context = context,
        scope = scope,
        session = session,
        callsManager = callsManager,
        sessionStore = sessionStore,
        logins = callingTokens,
        notifications = notifications,
        surfaceConditions = surfaceConditions,
        backgroundConnectionRunning = { backgroundConnection.value },
        outgoingResults = { number, since ->
            sessionStore.load()?.let { current -> (api.outgoingResult(current, number, since) as? HubResult.Ok)?.value }
        },
        releaseAppAudio = AppAudioMode(context)::release,
        outgoingLine = lineDirectory::headerFor,
        ringingLine = { number ->
            // Only an account with two or more lines names a line; with one, the call rings as it always did.
            val current = sessionStore.load()
            if (current == null || !LineVisibility.hasChoice(lineDirectory.lines.value)) {
                null
            } else {
                (ringingApi.lineOf(current, number) as? HubResult.Ok)?.value
            }
        },
    )

    /** "Test ring" in Settings: the real ringing path with a made-up caller, no call placed. */
    val testRing = TestRing(
        scope = scope,
        ringing = ringing,
        // The same one-surface rule as a real call: the call screen when the app is on screen, otherwise
        // the banner (phone in use) or the full-screen call screen (locked).
        showNotification = { call ->
            val surface = IncomingSurfaces.choose(CallScreenState.NOT_OPENED, surfaceConditions.read())
            notifications.update(CallNotifications.ID_TEST_RING, notifications.incoming(call, surface))
            if (surface == IncomingSurface.CALL_SCREEN) surfaceConditions.openCallScreen()
        },
        hideNotification = { notifications.cancel(CallNotifications.ID_TEST_RING) },
        callInProgress = { callController.state.value != null },
        callerName = context.getString(R.string.test_ring_caller),
    )

    private val _signedIn = MutableStateFlow(sessionStore.load() != null)
    val signedIn: StateFlow<Boolean> = _signedIn.asStateFlow()

    /** Why the phone is signed out when it was not the person's own choice, for the sign-in screen. */
    private val _signedOutNotice = MutableStateFlow<SignInProblem?>(null)
    val signedOutNotice: StateFlow<SignInProblem?> = _signedOutNotice.asStateFlow()

    /** The Settings switch "Stay connected in the background". */
    private val _stayConnected = MutableStateFlow(settings.stayConnected)
    val stayConnected: StateFlow<Boolean> = _stayConnected.asStateFlow()

    /** True while [StayConnectedService] is running, so the status line can say how calls arrive. */
    private val _backgroundConnection = MutableStateFlow(false)
    val backgroundConnection: StateFlow<Boolean> = _backgroundConnection.asStateFlow()

    private var inForeground = false
    private val backoff = ReconnectBackoff(jitter = { wait -> Random.nextLong(wait / JITTER_DIVISOR + 1) })
    private var retryAttempt = 0
    private var retryJob: Job? = null

    /** The in-app updater in `direct` builds; a no-op in `store` builds (see android/README.md, "In-app updates"). */
    val updates = AppUpdates(
        context = context,
        scope = scope,
        sessionStore = sessionStore,
        inCall = { callController.state.value != null },
        online = { network.online.value },
        backgroundConnection = backgroundConnection,
    )

    fun start() {
        notifications.createChannels()
        hubNotifications.createChannels()
        network.start()
        // The "Texts" channel exists only while the server has texting on.
        scope.launch { features.features.collect { hubNotifications.syncTextsChannel(it.texting) } }
        // The ringer follows the call: it rings while an incoming call rings, and stops on any change.
        scope.launch {
            callController.state.collect { call ->
                ringing.onCall(call)
                if (call != null) testRing.onRealCall()
            }
        }
        ringEnvironment.watch(ringing::onRingerSettingsChanged)
        // The power button silences a ringing call and leaves it ringing, like the system phone app.
        ringEnvironment.watchScreenOff {
            if (ringing.silence()) Log.i(TAG, "Screen off while ringing: ring silenced, the call still rings")
        }
        callController.onCallCleared = {
            disconnectIfUnwanted()
            // A call push may have woken the app; this is a chance to start holding the socket.
            syncBackgroundConnection()
        }

        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                inForeground = true
                syncBackgroundConnection()
                connectIfSignedIn()
                refreshBusinessNumber()
                unread.refresh()
                features.refresh()
                refreshLines()
                syncPushRegistration()
            }

            override fun onStop(owner: LifecycleOwner) {
                inForeground = false
                disconnectIfUnwanted()
            }
        })

        scope.launch {
            network.online.drop(1).collect { online ->
                if (online) {
                    retryAttempt = 0
                    session.onNetworkAvailable()
                    revokePendingSession()
                } else {
                    session.onNetworkLost()
                }
            }
        }
        scope.launch { session.status.collect(::onRegistrationStatus) }
        scope.launch { revokePendingSession() }
        // Covers a process started by a push or by Android restarting it; boot and app updates
        // come through StartAtBootReceiver.
        syncBackgroundConnection()
        updates.start()
    }

    // region Background connection

    /** Whether [StayConnectedService] should be running now. */
    fun backgroundConnectionWanted(): Boolean =
        ConnectionPolicy.serviceShouldRun(signedIn = sessionStore.load() != null, stayConnected = settings.stayConnected)

    /** Starts or stops [StayConnectedService] to match sign-in and the Settings switch. */
    fun syncBackgroundConnection() {
        if (backgroundConnectionWanted()) {
            if (!_backgroundConnection.value) StayConnectedService.start(context)
        } else {
            StayConnectedService.stop(context)
        }
    }

    /** The Settings switch. Off stops the service and returns to push-only ringing. */
    fun setStayConnected(enabled: Boolean) {
        settings.stayConnected = enabled
        _stayConnected.value = enabled
        syncBackgroundConnection()
    }

    /** Called by [StayConnectedService] once it is in the foreground. */
    fun onBackgroundConnectionStarted() {
        _backgroundConnection.value = true
        connectIfSignedIn()
    }

    /** Called by [StayConnectedService] when it stops, or Android stops it. */
    fun onBackgroundConnectionStopped() {
        _backgroundConnection.value = false
        disconnectIfUnwanted()
    }

    private fun socketWanted(): Boolean = ConnectionPolicy.socketWanted(
        signedIn = sessionStore.load() != null,
        inForeground = inForeground,
        callInProgress = callController.state.value != null,
        serviceRunning = _backgroundConnection.value,
    )

    private fun disconnectIfUnwanted() {
        if (!socketWanted()) {
            cancelRetry()
            session.disconnect()
        }
    }

    /**
     * Retries a failed login by itself while the socket is wanted. The SDK already retries a
     * dropped socket for about a minute; this covers what it gives up on, and a login token the
     * server could not hand out. The wait is a coroutine delay: no wakelock, so in Doze it may
     * run late, and the network callback or a push gets there first.
     */
    private fun onRegistrationStatus(status: RegistrationStatus) {
        when {
            status == RegistrationStatus.Connected -> {
                retryAttempt = 0
                cancelRetry()
            }
            ConnectionPolicy.shouldRetry(status, network.online.value) && socketWanted() -> {
                if (retryJob?.isActive == true) return
                val wait = backoff.delayFor(retryAttempt++)
                Log.i(TAG, "Login failed; trying again in ${wait / 1000} s")
                retryJob = scope.launch {
                    delay(wait)
                    if (socketWanted() && !session.isConnectedOrConnecting && callController.state.value == null) {
                        session.connect()
                    }
                }
            }
        }
    }

    private fun cancelRetry() {
        retryJob?.cancel()
        retryJob = null
    }

    // endregion

    /** Runs [block] on the main thread; for callbacks that arrive on other threads. */
    fun onMain(block: AppGraph.() -> Unit) {
        scope.launch { block() }
    }

    /**
     * Signs in with Google and gets this phone's session from the server.
     * Returns null when signed in, or what went wrong for the sign-in screen.
     * [activityContext] must be the visible Activity: Google's account chooser opens over it.
     */
    suspend fun signInWithGoogle(activityContext: Context): SignInProblem? {
        if (BuildConfig.HUB_URL.isEmpty() || BuildConfig.GOOGLE_SERVER_CLIENT_ID.isEmpty()) {
            return SignInProblem.NotSetUp(context.getString(R.string.sign_in_error_build_not_set_up))
        }
        // Ask the server first, so the person is not sent to Google only to fail afterwards. The one-time nonce
        // it hands out goes into Google's ID request, so the token that comes back can be used once only.
        val nonce = when (val answer = api.signInNonce()) {
            is HubResult.Failed -> return SignInProblem.from(answer.error)
            is HubResult.Ok -> answer.value
        }
        val google = google.signIn(activityContext, nonce)
        SignInProblem.from(google)?.let { return it }
        val idToken = (google as GoogleSignInResult.Token).idToken
        return when (val answer = api.signInWithGoogle(idToken, deviceName())) {
            is HubResult.Failed -> SignInProblem.from(answer.error)
            is HubResult.Ok -> {
                sessionStore.clearCallingToken()
                sessionStore.save(answer.value.session)
                _signedOutNotice.value = null
                _signedIn.value = true
                if (inForeground) connectIfSignedIn()
                syncBackgroundConnection()
                unread.refresh()
                features.refresh()
                refreshLines()
                syncPushRegistration()
                null
            }
        }
    }

    /** The server answered "not signed in" to a request made outside this class, such as the call history. */
    fun sessionRevokedByServer() {
        onMain { onSessionRevoked() }
    }

    /** Signs out here and ends the session on the server (now, or as soon as it can be reached). */
    fun signOut() {
        val current = sessionStore.load()
        callListCache.clear()
        messagesListCache.clear()
        legacyVoicemailCache.clear()
        clearNotificationState()
        cancelRetry()
        session.disconnect()
        sessionStore.clear()
        lineDirectory.clear()
        _signedIn.value = false
        syncBackgroundConnection()
        if (current != null) {
            sessionStore.pendingRevoke = current
            scope.launch { revokePendingSession() }
        }
        scope.launch { google.clearState(context) }
    }

    /**
     * A message, voicemail or meeting-hold push from the Worker. Runs on the messaging service's thread and returns
     * once the notification is posted (or skipped); the badges are asked again either way.
     */
    suspend fun onHubPush(push: HubPush) {
        onMain { unread.refresh() }
        hubPushes.handle(push)
    }

    private fun onMessageRead(callId: String) {
        hubNotifications.cancelMessage(callId)
        onMain { unread.refresh() }
    }

    /** The owner opened a person's texts and the server marked them read: their notification goes, the badge follows. */
    fun onTextsRead(number: String) {
        hubNotifications.cancelText(number)
        onMain { unread.refresh() }
    }

    private fun syncPushRegistration() {
        scope.launch { pushRegistration.sync() }
    }

    /** Signed out: no badge, no notification about the account, and the next session registers its id again. */
    private fun clearNotificationState() {
        unread.clear()
        pushRegistration.forget()
        hubNotifications.cancelAll()
        // What the server offers, texts on their way and unsent words all belong to the account.
        features.clear()
        outbox.clear()
        drafts.clear()
    }

    /** Firebase rotated the token: log in again so Telnyx pushes to the new one, and tell the Worker. */
    fun onNewPushToken(token: String) {
        if (!pushTokens.onToken(token)) return
        if (sessionStore.load() == null) return
        syncPushRegistration()
        // A login already on its way picks the new token up by itself.
        if (socketWanted() && callController.state.value == null && session.status.value == RegistrationStatus.Connected) {
            session.disconnect()
            session.connect()
        }
    }

    /** Retry button on the status line. */
    fun reconnect() {
        if (sessionStore.load() == null) return
        if (callController.state.value != null) return
        retryAttempt = 0
        cancelRetry()
        session.disconnect()
        session.connect()
    }

    /**
     * For an outgoing call: waits for the socket login (starting it if the app was idle or
     * the last try failed). The home screen shows "ready" from push alone, so a quick tap
     * can come before the login finishes. Returns whether the phone is connected.
     */
    suspend fun awaitConnected(): Boolean {
        when (session.status.value) {
            RegistrationStatus.Connected, RegistrationStatus.Connecting -> Unit
            else -> reconnect()
        }
        val settled = withTimeoutOrNull(CONNECT_WAIT_MS) {
            session.status.first { it == RegistrationStatus.Connected || it is RegistrationStatus.Offline }
        }
        return settled == RegistrationStatus.Connected
    }

    private fun connectIfSignedIn() {
        if (sessionStore.load() == null) return
        if (session.isConnectedOrConnecting || callController.state.value != null) return
        session.connect()
    }

    /** The business number can change on the server; outgoing calls always use the latest. */
    private fun refreshBusinessNumber() {
        val current = sessionStore.load() ?: return
        scope.launch {
            val result = api.businessNumber(current)
            if (result is HubResult.Ok && sessionStore.load()?.deviceId == current.deviceId) {
                sessionStore.updateBusinessNumber(result.value)
            }
        }
    }

    /** Asks the server for the business lines (they change without an app update: a line is added on the server). */
    private fun refreshLines() {
        val current = sessionStore.load() ?: return
        scope.launch { lineDirectory.refresh(current) }
    }

    private suspend fun revokePendingSession() {
        val pending = sessionStore.pendingRevoke ?: return
        if (api.signOut(pending) is HubResult.Ok && sessionStore.pendingRevoke?.deviceId == pending.deviceId) {
            sessionStore.pendingRevoke = null
        }
    }

    /** The server no longer knows this session (removed in the Hub): sign out here too. */
    private fun onSessionRevoked() {
        if (sessionStore.load() == null) return
        cancelRetry()
        session.disconnect()
        sessionStore.clear()
        lineDirectory.clear()
        callListCache.clear()
        messagesListCache.clear()
        legacyVoicemailCache.clear()
        clearNotificationState()
        _signedOutNotice.value = SignInProblem.SignedOutRemotely
        _signedIn.value = false
        syncBackgroundConnection()
    }

    private fun deviceName(): String {
        val model = Build.MODEL.orEmpty().trim()
        val maker = Build.MANUFACTURER.orEmpty().trim()
        return when {
            model.isEmpty() -> "Android phone"
            maker.isEmpty() || model.startsWith(maker, ignoreCase = true) -> model
            else -> "${maker.replaceFirstChar { it.uppercase() }} $model"
        }
    }

    private companion object {
        const val TAG = "AppGraph"
        const val CONNECT_WAIT_MS = 15_000L

        /** Settings live in their own file, apart from the encrypted session. */
        const val SETTINGS_FILE = "commshub_settings"

        /** The encrypted copy of the call list, apart from the session. */
        const val CALL_CACHE_FILE = "commshub_call_cache"

        /** Which FCM id the Worker last accepted for this session (a device id and a hash, no secret). */
        const val NOTIFY_FILE = "commshub_notify"

        /** Retries are spread by up to a fifth of the wait. */
        const val JITTER_DIVISOR = 5L
    }
}
