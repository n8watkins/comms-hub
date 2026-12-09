package dev.n8builds.commshub.telnyx

import com.telnyx.webrtc.sdk.model.TelnyxErrorCode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TelnyxErrorsTest {

    @Test
    fun `local codes match the SDK registry`() {
        assertEquals(TelnyxErrorCode.WEBSOCKET_CONNECTION_FAILED.code, TelnyxErrors.WEBSOCKET_CONNECTION_FAILED)
        assertEquals(TelnyxErrorCode.WEBSOCKET_ERROR.code, TelnyxErrors.WEBSOCKET_ERROR)
        assertEquals(TelnyxErrorCode.RECONNECTION_EXHAUSTED.code, TelnyxErrors.RECONNECTION_EXHAUSTED)
        assertEquals(TelnyxErrorCode.GATEWAY_FAILED.code, TelnyxErrors.GATEWAY_FAILED)
        assertEquals(TelnyxErrorCode.LOGIN_FAILED.code, TelnyxErrors.LOGIN_FAILED)
        assertEquals(TelnyxErrorCode.INVALID_CREDENTIALS.code, TelnyxErrors.INVALID_CREDENTIALS)
        assertEquals(TelnyxErrorCode.AUTHENTICATION_REQUIRED.code, TelnyxErrors.AUTHENTICATION_REQUIRED)
        assertEquals(TelnyxErrorCode.NETWORK_OFFLINE.code, TelnyxErrors.NETWORK_OFFLINE)
        assertEquals(TelnyxErrorCode.MEDIA_MICROPHONE_PERMISSION_DENIED.code, TelnyxErrors.MEDIA_MICROPHONE_PERMISSION_DENIED)
    }

    @Test
    fun `registration errors are told apart from call errors`() {
        assertTrue(TelnyxErrors.isRegistrationError(TelnyxErrors.INVALID_CREDENTIALS))
        assertTrue(TelnyxErrors.isRegistrationError(TelnyxErrors.GATEWAY_FAILED))
        assertTrue(TelnyxErrors.isRegistrationError(TelnyxErrors.NETWORK_OFFLINE))
        assertFalse(TelnyxErrors.isRegistrationError(TelnyxErrorCode.SDP_CREATE_OFFER_FAILED.code))
        assertFalse(TelnyxErrors.isRegistrationError(TelnyxErrors.MEDIA_MICROPHONE_PERMISSION_DENIED))
        assertFalse(TelnyxErrors.isRegistrationError(null))
    }

    @Test
    fun `offline reasons are plain sentences`() {
        assertEquals(OfflineKind.WRONG_CREDENTIALS, TelnyxErrors.offlineFor(TelnyxErrors.INVALID_CREDENTIALS).kind)
        assertEquals(OfflineKind.WRONG_CREDENTIALS, TelnyxErrors.offlineFor(TelnyxErrors.LOGIN_FAILED).kind)
        assertEquals(OfflineKind.NO_NETWORK, TelnyxErrors.offlineFor(TelnyxErrors.NETWORK_OFFLINE).kind)
        assertEquals(OfflineKind.SERVER, TelnyxErrors.offlineFor(TelnyxErrors.GATEWAY_FAILED).kind)
        assertEquals(OfflineKind.OTHER, TelnyxErrors.offlineFor(null).kind)
        assertEquals("No internet connection", TelnyxErrors.offlineFor(TelnyxErrors.NETWORK_OFFLINE).reason)
    }
}
