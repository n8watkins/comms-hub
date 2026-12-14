package dev.n8builds.commshub.ui.keypad

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithText
import dev.n8builds.commshub.call.CallDirection
import dev.n8builds.commshub.call.CallPhase
import dev.n8builds.commshub.call.CallSession
import dev.n8builds.commshub.data.FromLine
import dev.n8builds.commshub.data.LineVisibility
import dev.n8builds.commshub.data.N8_LINE
import dev.n8builds.commshub.data.TFP_LINE
import dev.n8builds.commshub.ui.call.CallScreen
import dev.n8builds.commshub.ui.components.LocalLines
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The generic "from your business number" and "Business line" sentences give way to the line when one is shown. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class LinesTextTest {
    @get:Rule val rule = createComposeRule()

    private val both = listOf(N8_LINE, TFP_LINE)
    private val fromBusiness = "From your business number, (555) 555-0100"

    private fun keypad(lines: List<dev.n8builds.commshub.data.LineInfo>) = rule.setContent {
        CommsHubTheme(dynamicColor = false) {
            KeypadScreen(
                chrome = TabChrome.standard(MainTab.KEYPAD, {}, 0, {}, null, {}, SnackbarHostState()),
                callerIdNumber = "+15555550100",
                dialed = "5555550123",
                onDialedChange = {},
                onCall = {},
                lines = lines,
                fromLine = FromLine.selected(lines, "techforpros"),
            )
        }
    }

    @Test
    fun `the keypad drops the business number sentence when the picker shows`() {
        keypad(both)
        rule.onAllNodesWithText(fromBusiness).assertCountEquals(0)
    }

    @Test
    fun `the keypad keeps the sentence with one line`() {
        keypad(listOf(N8_LINE))
        rule.onAllNodesWithText(fromBusiness).assertCountEquals(1)
    }

    private fun ring(lines: List<dev.n8builds.commshub.data.LineInfo>, direction: CallDirection) = rule.setContent {
        CommsHubTheme(dynamicColor = false) {
            CompositionLocalProvider(LocalLines provides lines) {
                CallScreen(
                    call = CallSession("l", direction, "+15555550101", "Alex Example", CallPhase.Ringing.takeIf { direction == CallDirection.INCOMING } ?: CallPhase.Dialing, lineId = "techforpros"),
                    nowMillis = 0, onAnswer = {}, onDecline = {}, onHangUp = {}, onMute = {},
                    onToggleSpeaker = {}, onSelectEndpoint = {}, onDtmf = {},
                )
            }
        }
    }

    @Test
    fun `an incoming call with a line shown has no generic business line text`() {
        ring(both, CallDirection.INCOMING)
        rule.onAllNodesWithText("Business line").assertCountEquals(0)
        rule.onAllNodesWithText("techforpros.com line").assertCountEquals(1)
    }

    @Test
    fun `an incoming call with one line keeps the generic text`() {
        ring(listOf(N8_LINE), CallDirection.INCOMING)
        rule.onAllNodesWithText("Business line").assertCountEquals(1)
    }

    @Test
    fun `an outgoing call with a line shown says the line once, not the business number too`() {
        ring(both, CallDirection.OUTGOING)
        rule.onAllNodesWithText("From your business number").assertCountEquals(0)
        rule.onAllNodesWithText("From the techforpros.com line").assertCountEquals(1)
    }

    @Test
    fun `the call screen line is the call's line only while two or more lines are known`() {
        assertEquals(TFP_LINE, LineVisibility.callLine("techforpros", both))
        assertNull(LineVisibility.callLine("techforpros", listOf(TFP_LINE)))
        assertNull(LineVisibility.callLine(null, both))
        assertNull(LineVisibility.callLine("gone", both))
    }
}
