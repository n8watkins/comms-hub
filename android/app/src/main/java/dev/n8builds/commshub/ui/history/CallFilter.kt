package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind

/**
 * The chips above the plain call log. They narrow the pages already loaded; the server sends no other fields to filter on.
 * Voicemails and the receptionist's conversations are in the Messages tab, and meetings have their own tab.
 */
enum class CallFilter {
    ALL,
    MISSED;

    fun matches(item: CallItem): Boolean = when (this) {
        ALL -> true
        MISSED -> item.kind == CallKind.MISSED
    }
}

/** Which way a call went, for the small arrow on its card. */
enum class Direction { INCOMING, OUTGOING, MISSED, BLOCKED }
