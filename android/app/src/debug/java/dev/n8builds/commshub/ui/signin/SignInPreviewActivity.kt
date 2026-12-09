package dev.n8builds.commshub.ui.signin

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import dev.n8builds.commshub.auth.SignInProblem
import dev.n8builds.commshub.ui.theme.CommsHubTheme

/**
 * Debug builds only. Shows [SignInContent] in one state, so each state can be screenshotted
 * without a Google account or a server:
 *
 *     adb shell am start -n dev.n8builds.commshub/.ui.signin.SignInPreviewActivity --es state not_allowed
 *
 * The button does nothing here.
 */
class SignInPreviewActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val state = stateFor(intent.getStringExtra(EXTRA_STATE))
        setContent {
            CommsHubTheme {
                SignInContent(state = state, onSignIn = {})
            }
        }
    }

    private fun stateFor(name: String?): SignInState = when (name) {
        "working" -> SignInState.Working
        "cancelled" -> SignInState.Problem(SignInProblem.Cancelled)
        "revoked" -> SignInState.Problem(SignInProblem.SignedOutRemotely)
        "not_allowed" -> SignInState.Problem(SignInProblem.NotAllowed)
        "offline" -> SignInState.Problem(SignInProblem.NoNetwork)
        "unreachable" -> SignInState.Problem(SignInProblem.ServerUnreachable)
        "no_account" -> SignInState.Problem(SignInProblem.NoGoogleAccount)
        "rate_limited" -> SignInState.Problem(SignInProblem.RateLimited)
        "not_set_up" -> SignInState.Problem(SignInProblem.NotSetUp("Sign-in from the app is not set up on the server yet."))
        "other" -> SignInState.Problem(SignInProblem.Other("The server could not confirm this Google sign-in."))
        else -> SignInState.Ready
    }

    private companion object {
        const val EXTRA_STATE = "state"
    }
}
