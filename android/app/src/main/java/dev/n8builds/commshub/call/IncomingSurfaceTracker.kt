package dev.n8builds.commshub.call

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Keeps [IncomingSurfaces.choose] current for the one ringing incoming call.
 *
 * [CallController] tells it when a new incoming call starts ringing ([onRingingStarted]) and of every call
 * change ([onCall]); the call screen tells it when it shows or hides ([onCallScreenVisible]). [surface] is
 * null whenever no incoming call rings: outgoing calls, answered calls, ended calls, and a second call that
 * is turned away while one is up never get one. All methods run on the main thread.
 */
class IncomingSurfaceTracker(private val conditions: () -> SurfaceConditions) {

    private val _surface = MutableStateFlow<IncomingSurface?>(null)
    val surface: StateFlow<IncomingSurface?> = _surface.asStateFlow()

    private var ringingId: String? = null
    private var screenShowing = false
    private var leftScreen = false

    /** A new incoming call, [localId], is about to ring. Returns where it shows; call before it is put in the state. */
    fun onRingingStarted(localId: String): IncomingSurface {
        ringingId = localId
        leftScreen = false
        return choose()
    }

    /** The current call changed. Forgets the surface once the ringing call stops ringing or is replaced. */
    fun onCall(call: CallSession?) {
        val stillRinging = call != null && call.localId == ringingId && call.isIncoming && call.isRinging
        if (!stillRinging) {
            ringingId = null
            leftScreen = false
            _surface.value = null
        }
    }

    /** The call screen started (true) or stopped (false). */
    fun onCallScreenVisible(visible: Boolean) {
        if (!visible && screenShowing && ringingId != null) leftScreen = true
        screenShowing = visible
        if (ringingId != null) choose()
    }

    /** The call screen could not be opened: show the call as if the owner had left it. */
    fun onCallScreenNotOpened() {
        if (ringingId == null) return
        leftScreen = true
        choose()
    }

    private fun choose(): IncomingSurface {
        val screen = when {
            screenShowing -> CallScreenState.SHOWING
            leftScreen -> CallScreenState.LEFT
            else -> CallScreenState.NOT_OPENED
        }
        return IncomingSurfaces.choose(screen, conditions()).also { _surface.value = it }
    }
}
