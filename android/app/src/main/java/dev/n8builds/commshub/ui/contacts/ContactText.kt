package dev.n8builds.commshub.ui.contacts

import dev.n8builds.commshub.data.ContactItem
import dev.n8builds.commshub.phone.PhoneNumbers

/** Row text for the contact screens. Pure, so it is unit tested. */
object ContactText {

    /** The organization and the first number, with how many more numbers there are ("+2"); the name is the row's title. */
    fun subtitle(item: ContactItem): String {
        val first = item.numbers.firstOrNull()?.let(PhoneNumbers::formatForDisplay)
        val more = item.numbers.size - 1
        val number = if (first != null && more > 0) "$first +$more" else first
        return listOfNotNull(item.organization, number).joinToString(" · ")
    }

    /** The big letter of an avatar: the first letter or digit of the name, upper case; "#" when there is none. */
    fun initial(item: ContactItem): String =
        item.name.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "#"
}
