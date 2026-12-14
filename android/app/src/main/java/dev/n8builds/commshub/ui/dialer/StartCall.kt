package dev.n8builds.commshub.ui.dialer

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import dev.n8builds.commshub.AppGraph
import dev.n8builds.commshub.R
import dev.n8builds.commshub.call.CallController
import dev.n8builds.commshub.call.CallText
import dev.n8builds.commshub.call.DialDecision
import dev.n8builds.commshub.call.DialPolicy
import dev.n8builds.commshub.call.DialProblem
import dev.n8builds.commshub.call.DialProblems
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.ui.launch.RequestTrampolineActivity
import dev.n8builds.commshub.ui.call.CallActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * "Call this number" for any screen: the dial pad, Call back in the call history, and the contacts list.
 * Every path goes through [rememberStartCall], so each gets the same checks and the same plain words.
 *
 * Inside the app's screens, use the composition local:
 * ```
 * val startCall = LocalStartCall.current
 * Button(onClick = { startCall(number) }) { ... }
 * ```
 * From outside the screens (a notification, a widget), use [StartCall.intent].
 */
val LocalStartCall = staticCompositionLocalOf<(String) -> Unit> { { } }

/**
 * Like [LocalStartCall], for a call back that should go out on the line the original call came in on: the second
 * argument is that line's id, or null to use the "From" picker's line. Only a list item that carries a line
 * (a call, a voicemail, a meeting) has one to name.
 */
val LocalStartCallOnLine = staticCompositionLocalOf<(String, String?) -> Unit> { { _, _ -> } }

object StartCall {
    /**
     * Opens the app and calls [number] at once, with the same checks as the dial pad. It goes through
     * [RequestTrampolineActivity], which is not exported, so only the app can send it: wrap it in an immutable PendingIntent.
     */
    fun intent(context: Context, number: String): Intent = RequestTrampolineActivity.dialIntent(context, number, place = true)

    /**
     * The phone's own dialer with the number filled in: the way an emergency number is called. The app
     * never calls 911 through the business line (it would not carry the phone's location), and
     * `ACTION_DIAL` leaves the final tap to the owner, as Android requires for emergency numbers.
     */
    fun emergencyIntent(number: String): Intent =
        Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}

/**
 * Returns the function that starts a call to a number. It checks the number ([DialPolicy]), hands an
 * emergency number to the phone's dialer, asks for the microphone if needed, waits for the Telnyx login,
 * then opens the call screen. Every refusal is one sentence in [snackbar].
 *
 * [onAskingMicrophone] lets the activity note that it asked (Android shows the dialog only twice).
 * [onStarted] runs once the call is placed, with the number as typed.
 *
 * The function takes the number and the id of the line to call from: a call back names the line the original call came
 * in on, and null means the "From" picker's line (with one line, no line is named at all; see [dev.n8builds.commshub.data.FromLine]).
 */
@Composable
fun rememberStartCall(
    graph: AppGraph,
    snackbar: SnackbarHostState,
    onAskingMicrophone: () -> Unit = {},
    onStarted: (String) -> Unit = {},
): (String, String?) -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val started by rememberUpdatedState(onStarted)
    val asking by rememberUpdatedState(onAskingMicrophone)
    var waitingForMic by rememberSaveable { mutableStateOf<String?>(null) }
    var waitingLine by rememberSaveable { mutableStateOf<String?>(null) }
    val runner = remember(graph, snackbar, context, scope) { CallStarter(graph, snackbar, context, scope) }
    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val number = waitingForMic
        val line = waitingLine
        waitingForMic = null
        waitingLine = null
        if (number == null) return@rememberLauncherForActivityResult
        if (granted) runner.place(number, line, started) else runner.say(DialProblem.NO_MICROPHONE)
    }
    return remember(runner, micLauncher) {
        { number: String, lineId: String? ->
            when (val decision = DialPolicy.check(number)) {
                is DialDecision.Emergency -> runner.handOff(decision.number)
                is DialDecision.Refused -> runner.say(decision.reason)
                is DialDecision.Place -> if (runner.microphoneAllowed()) {
                    runner.place(number, lineId, started)
                } else {
                    waitingForMic = number
                    waitingLine = lineId
                    asking()
                    micLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
            }
        }
    }
}

private class CallStarter(
    private val graph: AppGraph,
    private val snackbar: SnackbarHostState,
    private val context: Context,
    private val scope: CoroutineScope,
) {
    fun microphoneAllowed(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun place(number: String, lineId: String?, onStarted: (String) -> Unit) {
        scope.launch {
            // The home screen can show "ready" while the socket login is still running; a call waits
            // for it, and starts it if the app was idle.
            if (!graph.awaitConnected()) {
                say(DialProblems.forStatus(graph.session.status.value))
                return@launch
            }
            when (val result = graph.callController.placeCall(number, lineId)) {
                CallController.PlaceCallResult.Started -> {
                    onStarted(number)
                    context.startActivity(Intent(context, CallActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                is CallController.PlaceCallResult.Refused -> say(result.problem)
                is CallController.PlaceCallResult.Emergency -> handOff(result.number)
            }
        }
    }

    fun handOff(number: String) {
        try {
            context.startActivity(StartCall.emergencyIntent(number))
            show(context.getString(R.string.dial_emergency_handoff, PhoneNumbers.formatForDisplay(number)))
        } catch (_: ActivityNotFoundException) {
            show(context.getString(R.string.dial_refused_emergency))
        }
    }

    fun say(problem: DialProblem) = show(context.getString(CallText.dialProblemRes(problem)))

    private fun show(message: String) {
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            snackbar.showSnackbar(message)
        }
    }
}
