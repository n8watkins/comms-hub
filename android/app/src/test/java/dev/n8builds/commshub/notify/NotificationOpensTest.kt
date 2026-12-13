package dev.n8builds.commshub.notify

import dev.n8builds.commshub.ui.shell.MainTab
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NotificationOpensTest {

    @Test
    fun `a message tap opens that message on the Messages tab`() {
        val target = NotificationOpens.targetOf("message", "call-1", null)
        assertEquals(OpenTarget.Message("call-1"), target)
        assertEquals(MainTab.MESSAGES, target!!.tab())
    }

    @Test
    fun `a hold tap opens Meetings, and Decline asks first`() {
        assertEquals(OpenTarget.Meeting("bk_1", askDecline = false), NotificationOpens.targetOf("meeting", null, "bk_1"))
        val decline = NotificationOpens.targetOf("decline", null, "bk_1")
        assertEquals(OpenTarget.Meeting("bk_1", askDecline = true), decline)
        assertEquals(MainTab.MEETINGS, decline!!.tab())
    }

    @Test
    fun `other intents open nothing`() {
        assertNull(NotificationOpens.targetOf(null, "call-1", "bk_1"))
        assertNull(NotificationOpens.targetOf("message", null, null))
        assertNull(NotificationOpens.targetOf("meeting", "call-1", " "))
        assertNull(NotificationOpens.targetOf("call", "call-1", null))
    }
}
