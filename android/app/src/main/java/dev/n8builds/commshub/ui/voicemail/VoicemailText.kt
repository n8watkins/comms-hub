package dev.n8builds.commshub.ui.voicemail

import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.ui.history.HistoryText

/** Row text for the voicemail list. Pure, so it is unit tested. */
object VoicemailText {

    /** How many characters of the words a row shows before it cuts. */
    const val PREVIEW_CHARS = 140

    /** The start of a voicemail's words on one line, cut at a word end with an ellipsis; null when there are none. */
    fun preview(transcript: String?, max: Int = PREVIEW_CHARS): String? {
        val flat = transcript?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
        if (flat.isEmpty()) return null
        if (flat.length <= max) return flat
        val cut = flat.substring(0, max)
        val lastSpace = cut.lastIndexOf(' ')
        val trimmed = if (lastSpace > max / 2) cut.substring(0, lastSpace) else cut
        return trimmed.trimEnd(' ', ',', '.', ';', ':', '-') + "…"
    }

    /** "0:42" for the voicemail's length, falling back to the call length; null when neither is known. */
    fun length(item: CallItem): String? = HistoryText.duration(item.recordingSecs ?: item.durationSecs)
}
