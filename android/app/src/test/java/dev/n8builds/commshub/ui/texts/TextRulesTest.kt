package dev.n8builds.commshub.ui.texts

import dev.n8builds.commshub.data.TextDirection
import dev.n8builds.commshub.data.TextStatus
import dev.n8builds.commshub.data.TextingFixtures
import dev.n8builds.commshub.data.TextingFixtures.ALEX
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TextRulesTest {

    @Test
    fun `the compose box is off for STOP, the block list and numbers outside the US and Canada`() {
        assertNull(TextRules.composeBlock(ALEX, optedOut = false, blocked = false))
        assertEquals(ComposeBlock.OPTED_OUT, TextRules.composeBlock(ALEX, optedOut = true, blocked = false))
        assertEquals(ComposeBlock.BLOCKED, TextRules.composeBlock(ALEX, optedOut = true, blocked = true))
        assertEquals(ComposeBlock.NOT_US_CA, TextRules.composeBlock("+442071838750", optedOut = false, blocked = false))
        assertEquals(ComposeBlock.NOT_US_CA, TextRules.composeBlock("72345", optedOut = false, blocked = false))
        assertEquals(ComposeBlock.NOT_US_CA, TextRules.composeBlock("+19005550123", optedOut = false, blocked = false))
    }

    @Test
    fun `a texting state the server did not give does not block`() {
        assertNull(TextRules.composeBlock(ALEX, optedOut = null, blocked = false))
    }

    @Test
    fun `labels of the server's texts`() {
        fun out(status: TextStatus) = TextRules.label(TextingFixtures.text(direction = TextDirection.OUTGOING, status = status))
        assertEquals(SendLabel.SENDING, out(TextStatus.SENDING))
        assertEquals(SendLabel.SENDING, out(TextStatus.QUEUED))
        assertEquals(SendLabel.SENT, out(TextStatus.SENT))
        assertEquals(SendLabel.DELIVERED, out(TextStatus.DELIVERED))
        assertEquals(SendLabel.UNCONFIRMED, out(TextStatus.UNCONFIRMED))
        assertEquals(SendLabel.NOT_DELIVERED, out(TextStatus.FAILED))
        assertNull(TextRules.label(TextingFixtures.text()))
    }

    @Test
    fun `labels of texts on their way`() {
        val pending = OutgoingText("l1", ALEX, "Hi", "k", "2026-12-13T18:06:00Z")
        assertEquals(SendLabel.SENDING, TextRules.label(pending))
        assertEquals(SendLabel.NOT_SENT, TextRules.label(pending.copy(failure = SendFailure.Unknown(offline = true))))
        val sent = TextingFixtures.text(direction = TextDirection.OUTGOING, status = TextStatus.DELIVERED)
        assertEquals(SendLabel.DELIVERED, TextRules.label(pending.copy(sent = sent)))
    }

    @Test
    fun `problems and texts on their way always show their state`() {
        assertTrue(TextRules.alwaysShown(SendLabel.NOT_SENT))
        assertTrue(TextRules.alwaysShown(SendLabel.NOT_DELIVERED))
        assertTrue(TextRules.alwaysShown(SendLabel.SENDING))
        assertTrue(TextRules.alwaysShown(SendLabel.UNCONFIRMED))
        assertFalse(TextRules.alwaysShown(SendLabel.DELIVERED))
        assertFalse(TextRules.alwaysShown(SendLabel.SENT))
    }

    @Test
    fun `the reason under a text that was not sent`() {
        assertEquals(FailureDetail.Offline, TextRules.failureDetail(SendFailure.Unknown(offline = true)))
        assertNull(TextRules.failureDetail(SendFailure.Unknown(offline = false)))
        assertEquals(FailureDetail.Server("Daily cap."), TextRules.failureDetail(SendFailure.Refused("daily_cap_reached", "Daily cap.")))
        assertNull(TextRules.failureDetail(null))
    }
}
