package dev.n8builds.commshub.auth

import dev.n8builds.commshub.hub.HubError

/** Why signing in did not finish, as the sign-in screen explains it. */
sealed interface SignInProblem {
    /** The person closed the Google account chooser. Not an error. */
    data object Cancelled : SignInProblem

    /** The Google account is not the one allowed to use Comms Hub. */
    data object NotAllowed : SignInProblem

    data object NoNetwork : SignInProblem

    /** The Comms Hub server did not answer. */
    data object ServerUnreachable : SignInProblem

    data object NoGoogleAccount : SignInProblem

    data object RateLimited : SignInProblem

    /** This build or the server is missing a setting; [detail] says which. */
    data class NotSetUp(val detail: String) : SignInProblem

    data class Other(val detail: String) : SignInProblem

    /** The session was ended from the Hub (Settings, Devices): shown as a notice, not an error. */
    data object SignedOutRemotely : SignInProblem

    companion object {
        fun from(error: HubError): SignInProblem = when (error) {
            HubError.NoNetwork -> NoNetwork
            HubError.Unreachable -> ServerUnreachable
            HubError.NotAllowed -> NotAllowed
            HubError.RateLimited -> RateLimited
            is HubError.NotSetUp -> NotSetUp(error.message)
            HubError.SessionRevoked -> Other("The server did not accept the sign-in. Try again.")
            is HubError.Refused -> Other(error.message)
        }

        /** Null when Google produced a token and sign-in continues. */
        fun from(result: GoogleSignInResult): SignInProblem? = when (result) {
            is GoogleSignInResult.Token -> null
            GoogleSignInResult.Cancelled -> Cancelled
            GoogleSignInResult.NoAccount -> NoGoogleAccount
            is GoogleSignInResult.Failed -> Other(result.detail)
        }
    }
}
