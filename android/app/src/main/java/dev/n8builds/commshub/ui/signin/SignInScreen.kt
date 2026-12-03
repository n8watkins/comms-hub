package dev.n8builds.commshub.ui.signin

import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.ManageAccounts
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import dev.n8builds.commshub.R
import dev.n8builds.commshub.auth.SignInProblem

@Composable
fun SignInScreen(viewModel: SignInViewModel = viewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    SignInContent(state = state, onSignIn = { viewModel.signIn(context) })
}

/** The sign-in screen for a given [state]; stateless, so every state can be shown and checked. */
@Composable
fun SignInContent(state: SignInState, onSignIn: () -> Unit) {
    val working = state == SignInState.Working
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding(),
        ) {
            // The header sits at a fixed height, so a message appearing under the button never
            // moves the button the person just tapped.
            val top = (maxHeight * 0.2f).coerceIn(24.dp, 200.dp)
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 24.dp, end = 24.dp, top = top, bottom = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Column(
                    modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Header()
                    Spacer(Modifier.height(40.dp))
                    GoogleButton(working = working, onClick = onSignIn)
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = stringResource(R.string.sign_in_note),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                    (state as? SignInState.Problem)?.let { ProblemCard(it.problem) }
                }
            }
        }
    }
}

@Composable
private fun Header() {
    Box(
        modifier = Modifier
            .size(72.dp)
            .background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.Outlined.Call,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = Modifier.size(34.dp),
        )
    }
    Spacer(Modifier.height(24.dp))
    Text(
        text = stringResource(R.string.app_name),
        style = MaterialTheme.typography.headlineMedium,
        color = MaterialTheme.colorScheme.onBackground,
        textAlign = TextAlign.Center,
    )
    Spacer(Modifier.height(8.dp))
    Text(
        text = stringResource(R.string.sign_in_intro),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}

/**
 * "Sign in with Google" in Google's own button style (developers.google.com/identity/branding-guidelines):
 * the four-color G on a white button with a grey outline in light mode, on a near-black one in dark mode.
 */
@Composable
private fun GoogleButton(working: Boolean, onClick: () -> Unit) {
    val dark = isSystemInDarkTheme()
    val container = if (dark) Color(0xFF131314) else Color.White
    val content = if (dark) Color(0xFFE3E3E3) else Color(0xFF1F1F1F)
    val outline = if (dark) Color(0xFF8E918F) else Color(0xFF747775)
    Button(
        onClick = onClick,
        enabled = !working,
        shape = RoundedCornerShape(percent = 50),
        border = BorderStroke(1.dp, outline),
        colors = ButtonDefaults.buttonColors(
            containerColor = container,
            contentColor = content,
            disabledContainerColor = container,
            disabledContentColor = content,
        ),
        contentPadding = PaddingValues(horizontal = 20.dp),
        elevation = null,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (working) {
                CircularProgressIndicator(
                    modifier = Modifier.size(20.dp),
                    strokeWidth = 2.dp,
                    color = content,
                )
            } else {
                Image(painter = painterResource(R.drawable.ic_google_g), contentDescription = null, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.width(12.dp))
            Text(
                text = stringResource(if (working) R.string.sign_in_working else R.string.sign_in_button),
                fontSize = 16.sp,
                fontWeight = FontWeight.Medium,
            )
        }
    }
}

private data class ProblemCopy(
    val icon: ImageVector,
    @StringRes val title: Int,
    val body: String,
    /** Errors use the error colors; a cancel or a notice is shown neutrally. */
    val isError: Boolean,
)

@Composable
private fun copyFor(problem: SignInProblem): ProblemCopy = when (problem) {
    SignInProblem.Cancelled -> ProblemCopy(Icons.Outlined.Info, R.string.sign_in_cancelled_title, stringResource(R.string.sign_in_cancelled_body), false)
    SignInProblem.SignedOutRemotely -> ProblemCopy(Icons.Outlined.Info, R.string.sign_in_revoked_title, stringResource(R.string.sign_in_revoked_body), false)
    SignInProblem.NotAllowed -> ProblemCopy(Icons.Outlined.Block, R.string.sign_in_not_allowed_title, stringResource(R.string.sign_in_not_allowed_body), true)
    SignInProblem.NoNetwork -> ProblemCopy(Icons.Outlined.WifiOff, R.string.sign_in_offline_title, stringResource(R.string.sign_in_offline_body), true)
    SignInProblem.ServerUnreachable -> ProblemCopy(Icons.Outlined.CloudOff, R.string.sign_in_unreachable_title, stringResource(R.string.sign_in_unreachable_body), true)
    SignInProblem.NoGoogleAccount -> ProblemCopy(Icons.Outlined.ManageAccounts, R.string.sign_in_no_account_title, stringResource(R.string.sign_in_no_account_body), true)
    SignInProblem.RateLimited -> ProblemCopy(Icons.Outlined.Schedule, R.string.sign_in_rate_limited_title, stringResource(R.string.sign_in_rate_limited_body), true)
    is SignInProblem.NotSetUp -> ProblemCopy(Icons.Outlined.Settings, R.string.sign_in_not_set_up_title, problem.detail, true)
    is SignInProblem.Other -> ProblemCopy(Icons.Outlined.ErrorOutline, R.string.sign_in_other_title, problem.detail, true)
}

@Composable
private fun ProblemCard(problem: SignInProblem) {
    val copy = copyFor(problem)
    val container = if (copy.isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceContainerHigh
    val onContainer = if (copy.isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurface
    Spacer(Modifier.height(24.dp))
    Surface(
        color = container,
        contentColor = onContainer,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(copy.icon, contentDescription = null, modifier = Modifier.size(22.dp))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stringResource(copy.title), style = MaterialTheme.typography.titleSmall)
                Text(copy.body, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}
