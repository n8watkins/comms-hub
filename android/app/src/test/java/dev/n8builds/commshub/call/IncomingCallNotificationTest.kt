package dev.n8builds.commshub.call

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationManagerCompat
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The ringing notification's form for each surface: quiet under the call screen, alerting otherwise. */
@RunWith(RobolectricTestRunner::class)
class IncomingCallNotificationTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val notifications = CallNotifications(context)
    private val call = CallSession(
        localId = "a",
        direction = CallDirection.INCOMING,
        remoteNumber = "+15555550123",
        remoteName = "Test caller",
        phase = CallPhase.Ringing,
    )

    @Before
    fun channels() = notifications.createChannels()

    private val Notification.alertsOnce get() = flags and Notification.FLAG_ONLY_ALERT_ONCE != 0
    private val Notification.groupSilenced get() = groupAlertBehavior == Notification.GROUP_ALERT_SUMMARY && group != null

    @Test
    fun `under the call screen it is quiet - no banner and no full-screen intent - but still a call with Answer`() {
        val n = notifications.incoming(call, IncomingSurface.CALL_SCREEN)
        assertNull(n.fullScreenIntent)
        assertTrue(n.groupSilenced)
        assertEquals(Notification.CATEGORY_CALL, n.category)
        assertEquals(CallNotifications.CHANNEL_INCOMING, n.channelId)
        assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertNotNull(n.contentIntent)
        assertEquals(2, n.actions.size)
    }

    @Test
    fun `as a banner or full screen it alerts once and carries the full-screen intent`() {
        for (surface in listOf(IncomingSurface.HEADS_UP, IncomingSurface.FULL_SCREEN, null)) {
            val n = notifications.incoming(call, surface)
            assertNotNull("$surface", n.fullScreenIntent)
            assertFalse("$surface", n.groupSilenced)
            assertTrue("$surface", n.alertsOnce)
        }
    }

    @Test
    fun `after leaving the call screen the update alerts again`() {
        val n = notifications.incoming(call, IncomingSurface.HEADS_UP, alertAgain = true)
        assertFalse(n.alertsOnce)
        assertNotNull(n.fullScreenIntent)
    }

    @Test
    @Config(sdk = [35])
    fun `on Android 13 and later the call notification shows without the notification permission`() {
        shadowOf(context.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(false)
        assertTrue(notifications.incomingCallCanShow())
        assertFalse(notifications.canNotify())
    }

    @Test
    @Config(sdk = [31])
    fun `before Android 13 app notifications switched off hide it`() {
        shadowOf(context.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(false)
        assertFalse(notifications.incomingCallCanShow())
    }

    @Test
    fun `the Incoming calls category switched off hides it`() {
        assertTrue(notifications.incomingCallCanShow())
        val off = NotificationChannelCompat.Builder(CallNotifications.CHANNEL_INCOMING, NotificationManagerCompat.IMPORTANCE_NONE)
            .setName("Incoming calls")
            .build()
        NotificationManagerCompat.from(context).deleteNotificationChannel(CallNotifications.CHANNEL_INCOMING)
        NotificationManagerCompat.from(context).createNotificationChannel(off)
        assertFalse(notifications.incomingCallCanShow())
    }
}
