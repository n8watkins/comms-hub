package dev.n8builds.commshub.ui.texts

/**
 * The unsent words of each conversation, so leaving a thread and coming back keeps what was typed. In memory only:
 * never written to the phone, gone when the app's process ends or the owner signs out.
 */
class TextDrafts {
    private val drafts = HashMap<String, String>()

    fun get(number: String): String = drafts[number].orEmpty()

    fun set(number: String, words: String) {
        if (words.isEmpty()) drafts.remove(number) else drafts[number] = words
    }

    fun clear() = drafts.clear()
}
