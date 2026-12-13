package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.phone.PhoneNumbers

/** Row text for the contact screens. Pure, so it is unit tested. */
object ContactText {

    /** The organization and the first number, with how many more numbers there are ("+2"); the name is the row's title. */
    fun subtitle(item: ContactItem): String =
        listOfNotNull(item.organization, numberLine(item)?.replace(NO_BREAK_SPACE, ' ')).joinToString(" · ")

    /**
     * The first number with how many more there are ("+2"), for a line of its own under the organization. Its spaces
     * are non-breaking, so a large font never splits "(555) 010-0101" across two lines.
     */
    fun numberLine(item: ContactItem): String? {
        val first = item.numbers.firstOrNull()?.let(PhoneNumbers::formatForDisplay) ?: return null
        val more = item.numbers.size - 1
        return (if (more > 0) "$first +$more" else first).replace(' ', NO_BREAK_SPACE)
    }

    private const val NO_BREAK_SPACE = '\u00A0'

    /** The big letter of an avatar: the first letter or digit of the name, upper case; "#" when there is none. */
    fun initial(item: ContactItem): String =
        item.name.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "#"
}
