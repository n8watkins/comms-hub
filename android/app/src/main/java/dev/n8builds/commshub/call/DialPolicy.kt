package dev.n8builds.commshub.call

import dev.n8builds.commshub.telnyx.OfflineKind
import dev.n8builds.commshub.telnyx.RegistrationStatus

/** What happens to a number the owner asked to call. */
sealed interface DialDecision {
    /** Call it through the business line. [e164] is the number in E.164 form. */
    data class Place(val e164: String) : DialDecision

    /**
     * An emergency or crisis number. Never placed through the business line: the app hands it to the
     * phone's own dialer, which knows the phone's location and works without the app's connection.
     */
    data class Emergency(val number: String) : DialDecision

    data class Refused(val reason: DialProblem) : DialDecision
}

/** Why the app did not start a call. Each has its own plain sentence ([DialText]). */
enum class DialProblem {
    /** Not a phone number that can be called. */
    INVALID,

    /** Star and pound codes (`*67`, `#31#`) belong to the phone's carrier, not to the business line. */
    STAR_CODE,

    /** Service codes like 411 and 611. */
    SERVICE_CODE,

    /** Outside the US and Canada. */
    INTERNATIONAL,

    /** The Caribbean and the US territories: +1 numbers billed like international calls. */
    OUTSIDE_US_CA,

    /** 900, 976 and other special-rate numbers. */
    PREMIUM,

    /** The phone is not connected to the internet. */
    NO_NETWORK,

    /** The phone could not sign in to Telnyx in time. */
    NOT_CONNECTED,

    /** Another call is on. */
    IN_CALL,

    /** The server has no business number to call from. */
    NO_BUSINESS_NUMBER,

    /** The microphone permission was refused. */
    NO_MICROPHONE,

    /** The SDK would not start the call. */
    COULD_NOT_START,
}

object DialProblems {
    /** Why a call cannot start while the phone is not signed in to Telnyx. */
    fun forStatus(status: RegistrationStatus): DialProblem =
        if (status is RegistrationStatus.Offline && status.kind == OfflineKind.NO_NETWORK) {
            DialProblem.NO_NETWORK
        } else {
            DialProblem.NOT_CONNECTED
        }
}

/**
 * Which numbers the business line calls: US and Canadian numbers, including toll-free. The Worker applies
 * the same rules again before anything reaches the phone network (worker/src/outbound.ts,
 * `classifyDestination`), and Telnyx's outbound profile allows only the US and Canada; this copy lets the
 * app explain a refusal before it dials. Pure, so it is unit tested.
 */
object DialPolicy {

    /** Emergency and crisis numbers, handed to the phone's own dialer. */
    val EMERGENCY_NUMBERS = setOf("911", "112", "999", "000", "933", "988")

    /** NANP area codes outside the US mainland and Canada (the Caribbean, the US territories). */
    val NON_US_CA_AREA_CODES = setOf(
        "242", "246", "264", "268", "284", "340", "345", "441", "473", "649", "658", "664", "670", "671", "684",
        "721", "758", "767", "784", "787", "809", "829", "849", "868", "869", "876", "939",
    )

    val TOLL_FREE_AREA_CODES = setOf("800", "833", "844", "855", "866", "877", "888")

    private val SPECIAL_AREA_CODES = setOf(
        "900", "500", "521", "522", "523", "524", "525", "526", "527", "528", "529", "533", "544", "566", "577", "588",
        "600", "622", "700",
    )
    private val PREMIUM_EXCHANGES = setOf("976")
    private val SEPARATORS = Regex("[\\s().\\-/]")
    private val N11 = Regex("^[2-9]11$")
    private val NXX = Regex("^[2-9]\\d\\d$")
    private val PAID_TOLL_FREE = Regex("^88[0-79]$")

    fun check(input: String): DialDecision {
        val value = input.trim().replace(SEPARATORS, "")
        if (value.isEmpty()) return DialDecision.Refused(DialProblem.INVALID)
        if (value.contains('*') || value.contains('#')) return DialDecision.Refused(DialProblem.STAR_CODE)
        val plus = value.startsWith("+")
        val digits = if (plus) value.substring(1) else value
        if (digits.isEmpty() || !digits.all { it in '0'..'9' }) return DialDecision.Refused(DialProblem.INVALID)
        if (!plus && digits in EMERGENCY_NUMBERS) return DialDecision.Emergency(digits)
        if (!plus && N11.matches(digits)) return DialDecision.Refused(DialProblem.SERVICE_CODE)

        val national = when {
            plus && !digits.startsWith("1") -> return DialDecision.Refused(DialProblem.INTERNATIONAL)
            plus -> digits.substring(1)
            digits.startsWith("011") -> return DialDecision.Refused(DialProblem.INTERNATIONAL)
            digits.length == 11 && digits.startsWith("1") -> digits.substring(1)
            else -> digits
        }
        if (national.length != 10) return DialDecision.Refused(DialProblem.INVALID)
        val area = national.substring(0, 3)
        val exchange = national.substring(3, 6)
        if (!NXX.matches(area) || !NXX.matches(exchange) || N11.matches(area)) return DialDecision.Refused(DialProblem.INVALID)
        if (area in NON_US_CA_AREA_CODES) return DialDecision.Refused(DialProblem.OUTSIDE_US_CA)
        if (area in SPECIAL_AREA_CODES || exchange in PREMIUM_EXCHANGES) return DialDecision.Refused(DialProblem.PREMIUM)
        val unassignedTollFree = area[0] == '8' && area[1] == area[2] && area !in TOLL_FREE_AREA_CODES
        if (unassignedTollFree || PAID_TOLL_FREE.matches(area)) return DialDecision.Refused(DialProblem.PREMIUM)
        return DialDecision.Place("+1$national")
    }
}
