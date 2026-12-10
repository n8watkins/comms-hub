package dev.n8builds.commshub.ui.history

import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind

/** The chips above the calls list. They narrow the pages already loaded; the server sends no other fields to filter on. */
enum class CallFilter {
    ALL,
    MISSED,
    VOICEMAIL,

    /** The upcoming meetings the receptionist booked: a different list, shown by [dev.n8builds.commshub.ui.meetings.MeetingsScreen]. */
    MEETINGS;

    fun matches(item: CallItem): Boolean = when (this) {
        ALL -> true
        MISSED -> item.kind == CallKind.MISSED
        VOICEMAIL -> item.kind == CallKind.VOICEMAIL
        MEETINGS -> false
    }
}

/** Which way a call went, for the small arrow on its card. */
enum class Direction { INCOMING, OUTGOING, MISSED, BLOCKED }
