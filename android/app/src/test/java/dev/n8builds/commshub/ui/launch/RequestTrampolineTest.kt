package dev.n8builds.commshub.ui.launch

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ComponentInfo
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.test.core.app.ApplicationProvider
import dev.n8builds.commshub.BuildConfig
import dev.n8builds.commshub.call.CallNotifications
import dev.n8builds.commshub.notify.HoldContent
import dev.n8builds.commshub.notify.HubNotifications
import dev.n8builds.commshub.notify.MessageContent
import dev.n8builds.commshub.notify.NotificationOpens
import dev.n8builds.commshub.notify.OpenTarget
import dev.n8builds.commshub.ui.MainActivity
import dev.n8builds.commshub.ui.dialer.StartCall
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/**
 * Other apps on the phone must never make the business line call, text or act: a request reaches MainActivity only
 * through the app's own notifications, via the trampoline that no other app can start.
 */
@RunWith(RobolectricTestRunner::class)
class RequestTrampolineTest {

    private val app: Application = ApplicationProvider.getApplicationContext()
    private val context: Context = app

    @Before
    fun allowNotifications() {
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        CallNotifications(context).createChannels()
        HubNotifications(context).createChannels()
        InAppRequests.take()
    }

    @After
    fun empty() {
        InAppRequests.take()
    }

    private fun runTrampoline(intent: Intent, saved: Bundle? = null): RequestTrampolineActivity =
        Robolectric.buildActivity(RequestTrampolineActivity::class.java, intent).create(saved).get()

    private fun assertOpenedMainPlainly() {
        val started = shadowOf(app).nextStartedActivity
        assertEquals(ComponentName(context, MainActivity::class.java), started.component)
        // Nothing for MainActivity to read: the request went in-process.
        assertTrue(started.extras?.isEmpty ?: true)
        assertNull(started.data)
    }

    // What other apps can reach.

    @Test
    fun `the trampoline cannot be started by another app, and only MainActivity and two harmless library parts are open to all`() {
        val pm = context.packageManager
        assertFalse(pm.getActivityInfo(ComponentName(context, RequestTrampolineActivity::class.java), 0).exported)
        assertTrue(pm.getActivityInfo(ComponentName(context, MainActivity::class.java), 0).exported)

        val info = pm.getPackageInfo(
            context.packageName,
            PackageManager.GET_ACTIVITIES or PackageManager.GET_RECEIVERS or PackageManager.GET_SERVICES or PackageManager.GET_PROVIDERS,
        )
        fun ComponentInfo.permission(): String? = when (this) {
            is android.content.pm.ActivityInfo -> permission
            is android.content.pm.ServiceInfo -> permission
            is android.content.pm.ProviderInfo -> readPermission
            else -> null
        }
        val openToAnyApp = listOfNotNull(info.activities, info.receivers, info.services, info.providers)
            .flatMap { it.toList() }
            .filter { it.exported && it.permission() == null }
            .map { it.name }
            .toSet()
        val allowed = setOf(
            MainActivity::class.java.name,
            // core-telecom: told by the system that the microphone mute changed; it reads the state from AudioManager.
            "androidx.core.telecom.internal.MuteStateReceiver",
        ) + if (BuildConfig.DEBUG) {
            // compose ui-test-manifest (debug builds only): an empty activity for Compose tests.
            setOf("androidx.activity.ComponentActivity")
        } else {
            emptySet()
        }
        assertEquals(allowed, openToAnyApp)
    }

    @Test
    fun `the debug-only screens and receivers need DUMP, which only adb's shell holds`() {
        assumeTrue("release builds do not contain them", BuildConfig.DEBUG)
        val pm = context.packageManager
        val preview = ComponentName(context.packageName, "dev.n8builds.commshub.ui.signin.SignInPreviewActivity")
        assertEquals(android.Manifest.permission.DUMP, pm.getActivityInfo(preview, 0).permission)
        val ring = ComponentName(context.packageName, "dev.n8builds.commshub.call.DebugIncomingCallReceiver")
        assertEquals(android.Manifest.permission.DUMP, pm.getReceiverInfo(ring, 0).permission)
        val tooling = ComponentName(context.packageName, "androidx.compose.ui.tooling.PreviewActivity")
        assertEquals(android.Manifest.permission.DUMP, pm.getActivityInfo(tooling, 0).permission)
    }

    // The app's own paths still work.

    @Test
    fun `Call back on a missed-call notification fills the keypad, through the trampoline, immutable`() {
        CallNotifications(context).showMissedCall("+15555550100", null)
        val notification = posted().single { it.actions?.isNotEmpty() == true }
        val callBack = notification.actions.single().actionIntent
        val saved = shadowOf(callBack).savedIntent
        assertTrue(shadowOf(callBack).isActivity)
        assertTrue(shadowOf(callBack).flags and PendingIntent.FLAG_IMMUTABLE != 0)
        assertEquals(ComponentName(context, RequestTrampolineActivity::class.java), saved.component)

        val trampoline = runTrampoline(saved)
        assertTrue(trampoline.isFinishing)
        assertOpenedMainPlainly()
        assertEquals(AppRequest.Dial("+15555550100", place = false), InAppRequests.take())
    }

    @Test
    fun `message, meeting and decline notifications open their screen, through the trampoline, immutable`() {
        val hub = HubNotifications(context)
        hub.showMessage(MessageContent("call-1", voicemail = false, who = "Alex Example", summary = "Wants a quote"))
        hub.showHold(HoldContent("bk_1", callId = null, guest = "Sam Sample", startsAt = null, reason = null))

        val message = posted().single { it.channelId == HubNotifications.CHANNEL_MESSAGES }.contentIntent
        val hold = posted().single { it.channelId == HubNotifications.CHANNEL_MEETINGS }
        val decline = hold.actions.single { shadowOf(it.actionIntent).isActivity }.actionIntent
        val expected = listOf(
            message to OpenTarget.Message("call-1"),
            hold.contentIntent to OpenTarget.Meeting("bk_1", askDecline = false),
            decline to OpenTarget.Meeting("bk_1", askDecline = true),
        )
        for ((pending, target) in expected) {
            assertTrue("$target", shadowOf(pending).flags and PendingIntent.FLAG_IMMUTABLE != 0)
            val saved = shadowOf(pending).savedIntent
            assertEquals("$target", ComponentName(context, RequestTrampolineActivity::class.java), saved.component)
            runTrampoline(saved)
            assertOpenedMainPlainly()
            assertEquals(AppRequest.Open(target), InAppRequests.take())
        }
    }

    @Test
    fun `a text notification's intent opens that person's texts`() {
        runTrampoline(NotificationOpens.textIntent(context, "+15555550123"))
        assertOpenedMainPlainly()
        assertEquals(AppRequest.Open(OpenTarget.Texts("+15555550123")), InAppRequests.take())
    }

    @Test
    fun `StartCall's intent asks for the call, and only through the trampoline`() {
        val intent = StartCall.intent(context, "+15555550100")
        assertEquals(ComponentName(context, RequestTrampolineActivity::class.java), intent.component)
        runTrampoline(intent)
        assertEquals(AppRequest.Dial("+15555550100", place = true), InAppRequests.take())
    }

    // No repeats.

    @Test
    fun `a relaunch from Recents does not repeat the request`() {
        val again = RequestTrampolineActivity.dialIntent(context, "+15555550100", place = true)
            .addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
        runTrampoline(again)
        assertOpenedMainPlainly()
        assertNull(InAppRequests.take())
    }

    @Test
    fun `a recreated trampoline does not repeat the request`() {
        runTrampoline(RequestTrampolineActivity.dialIntent(context, "+15555550100", place = true), saved = Bundle())
        assertNull(InAppRequests.take())
    }

    @Test
    fun `an intent with nothing in it opens the app and asks for nothing`() {
        runTrampoline(RequestTrampolineActivity.intent(context))
        assertOpenedMainPlainly()
        assertNull(InAppRequests.take())
        assertNull(RequestTrampolineActivity.requestOf(Intent()))
        assertNull(RequestTrampolineActivity.requestOf(RequestTrampolineActivity.dialIntent(context, " ", place = true)))
    }

    private fun posted(): List<Notification> {
        val manager = context.getSystemService(NotificationManager::class.java)
        val all = shadowOf(manager).allNotifications
        assertNotNull(all)
        return all
    }
}
