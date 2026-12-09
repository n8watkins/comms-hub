package dev.n8builds.commshub.auth

import android.content.Context
import android.util.Log
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException

/** What the Google part of sign-in produced. */
sealed interface GoogleSignInResult {
    /** A Google ID token for the Comms Hub server to check. Never stored on the phone. */
    data class Token(val idToken: String) : GoogleSignInResult {
        override fun toString(): String = "Token(<redacted>)"
    }

    /** The person closed the Google sheet. */
    data object Cancelled : GoogleSignInResult

    /** No Google account on this phone that can sign in. */
    data object NoAccount : GoogleSignInResult

    data class Failed(val detail: String) : GoogleSignInResult
}

/**
 * "Sign in with Google" through Android's Credential Manager (developer.android.com,
 * "Implement Sign in with Google").
 *
 * It uses the button flow ([GetSignInWithGoogleOption]): it always shows the account
 * chooser, also offers adding an account, and works for accounts that need to confirm
 * their password again. The ID token is issued for [serverClientId], the "Web application"
 * OAuth client the Comms Hub server checks as the token's audience.
 */
class GoogleSignIn(private val serverClientId: String) {

    /** [nonce] is the server's one-time nonce; Google copies it into the ID token's `nonce` claim. */
    suspend fun signIn(activityContext: Context, nonce: String): GoogleSignInResult {
        val option = GetSignInWithGoogleOption.Builder(serverClientId = serverClientId).setNonce(nonce).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        return try {
            val credential = CredentialManager.create(activityContext).getCredential(activityContext, request).credential
            if (credential is CustomCredential && credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                GoogleSignInResult.Token(GoogleIdTokenCredential.createFrom(credential.data).idToken)
            } else {
                GoogleSignInResult.Failed("Google returned an unexpected kind of sign-in")
            }
        } catch (_: GetCredentialCancellationException) {
            GoogleSignInResult.Cancelled
        } catch (_: GetCredentialInterruptedException) {
            GoogleSignInResult.Cancelled
        } catch (_: NoCredentialException) {
            GoogleSignInResult.NoAccount
        } catch (e: GetCredentialException) {
            Log.w(TAG, "Google sign-in failed: ${e.type}")
            GoogleSignInResult.Failed(e.errorMessage?.toString() ?: "Google sign-in did not finish")
        } catch (e: GoogleIdTokenParsingException) {
            Log.w(TAG, "Google sign-in answer could not be read", e)
            GoogleSignInResult.Failed("Google's answer could not be read")
        }
    }

    /**
     * Tells the credential providers this app signed out, so the next sign-in shows the
     * account chooser again instead of picking the last account by itself.
     */
    suspend fun clearState(context: Context) {
        try {
            CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
        } catch (e: ClearCredentialException) {
            Log.w(TAG, "Could not clear the Google sign-in state: ${e.type}")
        }
    }

    private companion object {
        const val TAG = "GoogleSignIn"
    }
}
