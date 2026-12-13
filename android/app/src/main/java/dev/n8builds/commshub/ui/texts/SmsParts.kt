package dev.n8builds.commshub.ui.texts

/** How long a text is as the network counts it. */
data class PartCount(
    /** True when every character is in the GSM-7 alphabet (160 per part); false means UCS-2 (70 per part). */
    val plain: Boolean,
    /** Characters as the network counts them: GSM-7 septets, or UTF-16 units. */
    val units: Int,
    val parts: Int,
    /** The most [units] that fit [SmsParts.MAX_PARTS] parts in this encoding. */
    val maxUnits: Int,
) {
    val remaining: Int get() = maxUnits - units
    val fits: Boolean get() = parts <= SmsParts.MAX_PARTS
}

/**
 * The SMS part counter, by the server's rule (worker/src/texting/segments.ts): GSM-7 takes 160 characters in one part
 * and 153 per part once split, with ^ { } \ [ ] ~ | and the euro sign counting twice; any other character (an emoji,
 * most accented letters, curly quotes) makes the whole text UCS-2, 70 in one part and 67 per part, counted in UTF-16
 * units. A text may be at most [MAX_PARTS] parts: 612 plain characters, or 268 with an emoji. Pure, so it is unit tested.
 *
 * Counts are taken on the text as the server will store it ([clean]): line breaks kept, other control characters
 * dropped, trimmed.
 */
object SmsParts {
    const val MAX_PARTS = 4
    const val MAX_PLAIN = MAX_PARTS * 153
    const val MAX_SPECIAL = MAX_PARTS * 67

    private const val GSM_BASIC =
        "@£\$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
    private const val GSM_EXTENDED = "^{}\\[~]|€\u000C"
    private val BASIC = GSM_BASIC.toSet()
    private val EXTENDED = GSM_EXTENDED.toSet()
    private val CONTROL = Regex("[\\u0000-\\u0009\\u000b-\\u001f\\u007f]")

    /** The words as the server stores them (`cleanBody`): CR LF and CR become LF, other control characters go, trimmed. */
    fun clean(text: String): String = text.replace("\r\n", "\n").replace('\r', '\n').replace(CONTROL, "").trim()

    /** The count for [text] as typed (it is cleaned first). */
    fun count(text: String): PartCount {
        val words = clean(text)
        var septets = 0
        var plain = true
        for (ch in words) {
            when (ch) {
                in BASIC -> septets += 1
                in EXTENDED -> septets += 2
                else -> {
                    plain = false
                    break
                }
            }
        }
        if (plain) {
            val parts = if (septets <= 160) 1 else (septets + 152) / 153
            return PartCount(plain = true, units = septets, parts = parts, maxUnits = MAX_PLAIN)
        }
        val units = words.length
        val parts = if (units <= 70) 1 else (units + 66) / 67
        return PartCount(plain = false, units = units, parts = parts, maxUnits = MAX_SPECIAL)
    }

    /**
     * What the field holds after the owner changed [old] to [new]: typing stops at the limit. An edit that would go past
     * it is refused (the field keeps [old]); a paste is cut to the longest start that fits, never inside an emoji.
     */
    fun accept(old: String, new: String): String {
        if (count(new).fits) return new
        val pasted = new.length - old.length > 2
        if (!pasted && count(old).fits) return old
        // Binary search for the longest prefix that fits, on code point boundaries.
        var low = 0
        var high = new.codePointCount(0, new.length)
        while (low < high) {
            val mid = (low + high + 1) / 2
            if (count(new.substring(0, new.offsetByCodePoints(0, mid))).fits) low = mid else high = mid - 1
        }
        return new.substring(0, new.offsetByCodePoints(0, low))
    }

    /** Whether the small counter shows: in the last sixth of what fits (about 100 plain characters, 44 with an emoji). */
    fun showCounter(count: PartCount): Boolean = count.remaining <= count.maxUnits / 6
}
