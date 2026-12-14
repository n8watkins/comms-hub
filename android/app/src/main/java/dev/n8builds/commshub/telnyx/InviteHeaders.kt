package dev.n8builds.commshub.telnyx

import dev.n8builds.commshub.data.FromLine

/** Reads the SIP headers the Worker puts on the INVITE of an incoming call (worker/README.md, "Which line is ringing"). */
object InviteHeaders {
    private val LINE_ID = Regex("^[a-z0-9][a-z0-9-]{0,39}$")

    /**
     * The line id of the `X-Hub-Line` header among [headers] (name to value), or null when it is missing or not a line id.
     * Header names are case-insensitive. The Worker sends the header only while the account has two or more lines.
     */
    fun lineId(headers: List<Pair<String, String>>): String? =
        headers.firstOrNull { (name, _) -> name.trim().equals(FromLine.HEADER, ignoreCase = true) }
            ?.second?.trim()?.takeIf { LINE_ID.matches(it) }
}
