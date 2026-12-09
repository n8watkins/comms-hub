package dev.n8builds.commshub.telnyx

import dev.n8builds.commshub.hub.HubError

/**
 * Whether this phone is registered with Telnyx and can take and place calls,
 * as shown on the status line.
 */
sealed interface RegistrationStatus {
    data object Connected : RegistrationStatus

    data object Connecting : RegistrationStatus

    /** Not registered. [reason] is a short sentence for the user. */
    data class Offline(val reason: String, val kind: OfflineKind) : RegistrationStatus

    /** Not connected on purpose: signed out, or the app is in the background and relies on push. */
    data object Idle : RegistrationStatus
}

enum class OfflineKind {
    NO_NETWORK,

    /** Telnyx refused the login token. */
    WRONG_CREDENTIALS,
    SERVER,

    /** The Comms Hub server could not give this phone a login token. */
    HUB,
    OTHER,
}

/** Maps a failure to get a login token from the Comms Hub server to a plain sentence. */
object LoginErrors {
    fun offlineFor(error: HubError): RegistrationStatus.Offline = when (error) {
        HubError.NoNetwork -> RegistrationStatus.Offline("No internet connection", OfflineKind.NO_NETWORK)
        HubError.Unreachable -> RegistrationStatus.Offline("Could not reach the Comms Hub server", OfflineKind.HUB)
        is HubError.NotSetUp -> RegistrationStatus.Offline(error.message.trimEnd('.'), OfflineKind.HUB)
        HubError.RateLimited -> RegistrationStatus.Offline("The Comms Hub server asked to wait a minute", OfflineKind.HUB)
        HubError.SessionRevoked, HubError.NotAllowed -> RegistrationStatus.Offline("Signed out", OfflineKind.HUB)
        is HubError.Refused -> RegistrationStatus.Offline(error.message.trimEnd('.'), OfflineKind.HUB)
    }
}

/**
 * Maps Telnyx SDK error codes (the `TelnyxErrorCode` registry, 4xxxx numbers)
 * to a plain sentence. Codes are matched as numbers so this stays testable
 * without the SDK on the classpath.
 */
object TelnyxErrors {

    // Values from com.telnyx.webrtc.sdk.model.TelnyxErrorCode in SDK 3.8.3.
    const val WEBSOCKET_CONNECTION_FAILED = 45001
    const val WEBSOCKET_ERROR = 45002
    const val RECONNECTION_EXHAUSTED = 45003
    const val GATEWAY_FAILED = 45004
    const val LOGIN_FAILED = 46001
    const val INVALID_CREDENTIALS = 46002
    const val AUTHENTICATION_REQUIRED = 46003
    const val NETWORK_OFFLINE = 48001
    const val MEDIA_MICROPHONE_PERMISSION_DENIED = 42001

    /** Whether the error means the phone is no longer registered (as opposed to one call failing). */
    fun isRegistrationError(code: Int?): Boolean = code != null && (code / 1000 == 45 || code / 1000 == 46 || code == NETWORK_OFFLINE)

    fun offlineFor(code: Int?): RegistrationStatus.Offline = when (code) {
        NETWORK_OFFLINE -> RegistrationStatus.Offline("No internet connection", OfflineKind.NO_NETWORK)
        INVALID_CREDENTIALS, LOGIN_FAILED, AUTHENTICATION_REQUIRED ->
            RegistrationStatus.Offline("Telnyx did not accept this phone's sign-in", OfflineKind.WRONG_CREDENTIALS)
        GATEWAY_FAILED -> RegistrationStatus.Offline("Telnyx did not register this phone", OfflineKind.SERVER)
        RECONNECTION_EXHAUSTED -> RegistrationStatus.Offline("Could not reconnect to Telnyx", OfflineKind.SERVER)
        WEBSOCKET_CONNECTION_FAILED, WEBSOCKET_ERROR ->
            RegistrationStatus.Offline("Could not reach Telnyx", OfflineKind.SERVER)
        else -> RegistrationStatus.Offline("Disconnected from Telnyx", OfflineKind.OTHER)
    }
}
