package dev.n8builds.commshub.call

/** Why an outgoing call did not go through, or dropped. Each has its own plain sentence ([CallText.failureRes]). */
enum class CallFailure {
    NO_ANSWER,
    BUSY,
    DECLINED,
    INVALID_NUMBER,

    /** Telnyx refused it: outside the allowed destinations, or over the daily spending cap. */
    NOT_ALLOWED,

    /** The Telnyx balance is too low. */
    NO_FUNDS,

    /** The Worker turned the number away (the same rules as [DialPolicy]). */
    REFUSED_EMERGENCY,
    REFUSED_INTERNATIONAL,
    REFUSED_OUTSIDE_US_CA,
    REFUSED_PREMIUM,
    REFUSED_SERVICE_CODE,

    /** The line chosen to call from is not one of the account's (`refused:unknown_line`). */
    UNKNOWN_LINE,

    /** The connection dropped during the call and did not come back. */
    CONNECTION_LOST,

    /** Anything else. */
    FAILED,
}

/**
 * Turns what Telnyx and the Worker say about an ended outgoing call into a [CallFailure]. Pure, so it is
 * unit tested.
 *
 * Two sources, in this order of trust:
 * 1. The Worker's outcome (`GET /api/calling/outgoing`, worker/src/outbound.ts `Outcome`): exact, but it
 *    arrives a moment after the call ended.
 * 2. The SIP code on the BYE: at once. The Worker ends a call that did not connect with the closest SIP
 *    answer (486 busy, 404 not found, 603 declined or refused, 480 not available), so this is a good first
 *    guess that the Worker's outcome then refines.
 */
object CallFailures {

    /** The failure for a SIP final response, or null when it does not mean a failure (a normal hang-up). */
    fun fromSip(sipCode: Int?): CallFailure? = when (sipCode) {
        null, 200, 487 -> null
        402 -> CallFailure.NO_FUNDS
        403 -> CallFailure.NOT_ALLOWED
        404, 410, 484, 604 -> CallFailure.INVALID_NUMBER
        408, 480 -> CallFailure.NO_ANSWER
        486, 600 -> CallFailure.BUSY
        603 -> CallFailure.DECLINED
        else -> if (sipCode >= 400) CallFailure.FAILED else null
    }

    /**
     * The failure for the Worker's outcome. Null for an outcome that is not a failure (`connected`,
     * `cancelled`) or that this version of the app does not know, so the SIP guess stays.
     */
    fun fromServer(outcome: String?): CallFailure? = when (outcome) {
        "no_answer" -> CallFailure.NO_ANSWER
        "busy" -> CallFailure.BUSY
        "declined" -> CallFailure.DECLINED
        "invalid_number", "refused:invalid" -> CallFailure.INVALID_NUMBER
        "not_allowed" -> CallFailure.NOT_ALLOWED
        "no_funds" -> CallFailure.NO_FUNDS
        "failed" -> CallFailure.FAILED
        "refused:emergency" -> CallFailure.REFUSED_EMERGENCY
        "refused:international" -> CallFailure.REFUSED_INTERNATIONAL
        "refused:outside_us_ca" -> CallFailure.REFUSED_OUTSIDE_US_CA
        "refused:premium" -> CallFailure.REFUSED_PREMIUM
        "refused:service_code" -> CallFailure.REFUSED_SERVICE_CODE
        "refused:unknown_line" -> CallFailure.UNKNOWN_LINE
        else -> null
    }

    /** Whether the Worker's answer is final, so the app can stop asking. */
    fun isFinal(outcome: String?): Boolean = outcome != null
}
