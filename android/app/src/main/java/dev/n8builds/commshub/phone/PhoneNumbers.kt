package dev.n8builds.commshub.phone

/**
 * Phone number helpers for a US business line.
 *
 * Numbers are stored and sent to Telnyx in E.164 form (`+15555550100`).
 * They are shown to people in the US form (`(555) 555-0100`), or as plain
 * E.164 for numbers outside the North American Numbering Plan.
 *
 * This is deliberately small: it understands NANP numbers well and accepts any
 * other number the user types with a leading `+`. A full library (libphonenumber)
 * is not needed for one business line and would add a large dependency.
 */
object PhoneNumbers {

    private const val NANP_COUNTRY_CODE = "1"
    private const val NANP_LENGTH = 10
    private const val E164_MAX_DIGITS = 15
    private const val E164_MIN_DIGITS = 8

    /** Characters a person may type or paste around a number. */
    private val separators = Regex("[\\s().\\-/]")

    /**
     * Converts what a person typed into E.164, or returns null when it is not a
     * callable number.
     *
     * - `5555550100`, `(555) 555-0100`, `555.555.0100` become `+15555550100`.
     * - `15555550100` and `1 555 555 0100` become `+15555550100`.
     * - `+44 20 7946 0958` stays international: `+442079460958`.
     * - `011 44 20 7946 0958` (the US international prefix) becomes `+442079460958`.
     */
    fun toE164(input: String): String? {
        val trimmed = input.trim()
        if (trimmed.isEmpty()) return null
        val compact = trimmed.replace(separators, "")
        if (compact.isEmpty()) return null

        val international = when {
            compact.startsWith("+") -> compact.substring(1)
            compact.startsWith("011") -> compact.substring(3)
            else -> null
        }

        if (international != null) {
            if (!international.all { it.isDigit() }) return null
            if (international.startsWith(NANP_COUNTRY_CODE)) {
                val national = international.substring(1)
                return if (isValidNanp(national)) "+$international" else null
            }
            val digits = international.length
            return if (digits in E164_MIN_DIGITS..E164_MAX_DIGITS && international[0] != '0') {
                "+$international"
            } else {
                null
            }
        }

        if (!compact.all { it.isDigit() }) return null
        return when {
            compact.length == NANP_LENGTH && isValidNanp(compact) -> "+1$compact"
            compact.length == NANP_LENGTH + 1 && compact.startsWith(NANP_COUNTRY_CODE) &&
                isValidNanp(compact.substring(1)) -> "+$compact"
            else -> null
        }
    }

    /** True when [value] is already a well-formed E.164 number. */
    fun isE164(value: String): Boolean = toE164(value) == value

    /**
     * Formats a number for display.
     *
     * NANP numbers show as `(555) 555-0100`, other E.164 numbers as `+44 2079460958`,
     * and anything that is not a phone number (a SIP name, "anonymous") unchanged.
     */
    fun formatForDisplay(value: String): String {
        val e164 = toE164(value) ?: return value.trim()
        if (e164.startsWith("+1") && e164.length == NANP_LENGTH + 2) {
            val n = e164.substring(2)
            return "(${n.substring(0, 3)}) ${n.substring(3, 6)}-${n.substring(6)}"
        }
        return e164
    }

    /**
     * Formats digits while they are being typed on the dial pad, so the number
     * reads naturally as it grows: `555` -> `555`, `5555` -> `555-5`,
     * `5555550` -> `(555) 555-0`, `5555550100` -> `(555) 555-0100`.
     *
     * Input that starts with `+`, `*` or `#`, or is longer than a NANP number,
     * is shown as typed.
     */
    fun formatAsTyped(raw: String): String {
        if (raw.isEmpty() || !raw.all { it.isDigit() }) return raw
        val hasCountryCode = raw.length == NANP_LENGTH + 1 && raw.startsWith(NANP_COUNTRY_CODE)
        val digits = if (hasCountryCode) raw.substring(1) else raw
        val prefix = if (hasCountryCode) "1 " else ""
        val formatted = when {
            digits.length <= 3 -> digits
            digits.length <= 7 -> "${digits.substring(0, 3)}-${digits.substring(3)}"
            digits.length <= NANP_LENGTH ->
                "(${digits.substring(0, 3)}) ${digits.substring(3, 6)}-${digits.substring(6)}"
            else -> return raw
        }
        return prefix + formatted
    }

    /**
     * A NANP number is NXX-NXX-XXXX: area code and exchange both start with 2-9.
     */
    private fun isValidNanp(national: String): Boolean {
        if (national.length != NANP_LENGTH || !national.all { it.isDigit() }) return false
        return national[0] in '2'..'9' && national[3] in '2'..'9'
    }
}
