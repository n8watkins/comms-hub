package app.commshub.ui.keypad

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithText
import app.commshub.call.CallDirection
import app.commshub.call.CallPhase
import app.commshub.call.CallSession
import app.commshub.data.FromLine
import app.commshub.data.LineVisibility
import app.commshub.data.MAIN_LINE
import app.commshub.data.SECOND_LINE
import app.commshub.ui.call.CallScreen
import app.commshub.ui.components.LocalLines
import app.commshub.ui.shell.MainTab
import app.commshub.ui.shell.TabChrome
import app.commshub.ui.theme.CommsHubTheme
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

    private val both = listOf(MAIN_LINE, SECOND_LINE)
    private val fromBusiness = "From your business number, (555) 555-0100"

    private fun keypad(lines: List<app.commshub.data.LineInfo>) = rule.setContent {
        CommsHubTheme(dynamicColor = false) {
            KeypadScreen(
                chrome = TabChrome.standard(MainTab.KEYPAD, {}, 0, {}, null, {}, SnackbarHostState()),
                callerIdNumber = "+15555550100",
                dialed = "5555550123",
                onDialedChange = {},
                onCall = {},
                lines = lines,
                fromLine = FromLine.selected(lines, "second"),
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
        keypad(listOf(MAIN_LINE))
        rule.onAllNodesWithText(fromBusiness).assertCountEquals(1)
    }

    private fun ring(lines: List<app.commshub.data.LineInfo>, direction: CallDirection) = rule.setContent {
        CommsHubTheme(dynamicColor = false) {
            CompositionLocalProvider(LocalLines provides lines) {
                CallScreen(
                    call = CallSession("l", direction, "+15555550101", "Alex Example", CallPhase.Ringing.takeIf { direction == CallDirection.INCOMING } ?: CallPhase.Dialing, lineId = "second"),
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
        rule.onAllNodesWithText("Second line line").assertCountEquals(1)
    }

    @Test
    fun `an incoming call with one line keeps the generic text`() {
        ring(listOf(MAIN_LINE), CallDirection.INCOMING)
        rule.onAllNodesWithText("Business line").assertCountEquals(1)
    }

    @Test
    fun `an outgoing call with a line shown says the line once, not the business number too`() {
        ring(both, CallDirection.OUTGOING)
        rule.onAllNodesWithText("From your business number").assertCountEquals(0)
        rule.onAllNodesWithText("From the Second line line").assertCountEquals(1)
    }

    @Test
    fun `the call screen line is the call's line only while two or more lines are known`() {
        assertEquals(SECOND_LINE, LineVisibility.callLine("second", both))
        assertNull(LineVisibility.callLine("second", listOf(SECOND_LINE)))
        assertNull(LineVisibility.callLine(null, both))
        assertNull(LineVisibility.callLine("gone", both))
    }
}
