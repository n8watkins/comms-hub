package dev.n8builds.commshub.ui.settings

import androidx.annotation.StringRes
import dev.n8builds.commshub.R

/** The screens one level below the Settings list, in the order the list shows them. */
enum class SettingsCategory(@param:StringRes val title: Int) {
    HOURS(R.string.settings_hours),
    RINGING(R.string.settings_ringing),
    PHONE_SETUP(R.string.settings_phone_setup),
    BLOCKED(R.string.settings_blocked),
    DATA_STORAGE(R.string.settings_data_storage),
    ACCOUNT(R.string.settings_account),
    ABOUT(R.string.settings_about),
}

/** Every single setting or status row, so search can find it and a category screen can mark it. */
enum class SettingKey {
    HOURS_TAKE_ALL,
    HOURS_WEEK,
    RINGTONE,
    TEST_RING,
    STAY_CONNECTED,
    HIDE_CONNECTION,
    PUSH,
    NOTIFICATIONS,
    MICROPHONE,
    FULL_SCREEN,
    BLUETOOTH,
    BATTERY,
    BLOCKED_NUMBERS,
    STORAGE_USE,
    RETENTION_SUGGESTION,
    RETENTION_RECORDINGS,
    RETENTION_TRANSCRIPTS,
    GOOGLE_ACCOUNT,
    CALLER_ID,
    SIGN_OUT,
    VERSION,
}

/** One searchable setting: what it is called, the line under it, and other words someone might type for it. */
data class SettingItem(
    val key: SettingKey,
    val category: SettingsCategory,
    @param:StringRes val title: Int,
    @param:StringRes val body: Int,
    /** Lower case. Words that are not in the title or the line under it. */
    val keywords: List<String>,
)

/**
 * The list Settings search reads. Each category screen wraps every row in [Setting] with the row's key, and a test
 * draws each screen and fails when a row's key is missing here, or a key here has no row.
 */
object SettingsIndex {

    val items: List<SettingItem> = listOf(
        SettingItem(
            SettingKey.HOURS_TAKE_ALL, SettingsCategory.HOURS, R.string.hours_take_all_title, R.string.hours_take_all_body,
            listOf("receptionist", "assistant", "answer", "away", "vacation", "pause", "do not disturb", "quiet"),
        ),
        SettingItem(
            SettingKey.HOURS_WEEK, SettingsCategory.HOURS, R.string.hours_week_title, R.string.hours_week_note,
            listOf(
                "hours", "schedule", "schedules", "add schedule", "business hours", "weekdays", "weekend", "days", "quiet",
                "quiet hours", "time", "ring times", "night", "midnight",
            ),
        ),
        SettingItem(
            SettingKey.RINGTONE, SettingsCategory.RINGING, R.string.ringtone_title, R.string.settings_ringtone_body,
            listOf("sound", "tone", "ring", "music", "audio", "alert"),
        ),
        SettingItem(
            SettingKey.TEST_RING, SettingsCategory.RINGING, R.string.test_ring_title, R.string.test_ring_body,
            listOf("try", "check", "sound", "vibrate", "lock screen"),
        ),
        SettingItem(
            SettingKey.STAY_CONNECTED, SettingsCategory.RINGING, R.string.setup_stay_connected_title, R.string.setup_stay_connected_body,
            listOf("background", "connection", "always on", "online", "push"),
        ),
        SettingItem(
            SettingKey.HIDE_CONNECTION, SettingsCategory.RINGING, R.string.hide_connection_title, R.string.hide_connection_body,
            listOf("notification", "notice", "status bar", "persistent", "hide"),
        ),
        SettingItem(
            SettingKey.PUSH, SettingsCategory.PHONE_SETUP, R.string.setup_push_title, R.string.setup_push_body,
            listOf("push", "firebase", "wake", "closed"),
        ),
        SettingItem(
            SettingKey.NOTIFICATIONS, SettingsCategory.PHONE_SETUP, R.string.setup_notifications_title, R.string.setup_notifications_body,
            listOf("permission", "allow", "alerts"),
        ),
        SettingItem(
            SettingKey.MICROPHONE, SettingsCategory.PHONE_SETUP, R.string.setup_microphone_title, R.string.setup_microphone_body,
            listOf("mic", "permission", "allow", "voice", "audio"),
        ),
        SettingItem(
            SettingKey.FULL_SCREEN, SettingsCategory.PHONE_SETUP, R.string.setup_full_screen_title, R.string.setup_full_screen_body,
            listOf("lock screen", "incoming", "pop-up", "banner", "permission"),
        ),
        SettingItem(
            SettingKey.BLUETOOTH, SettingsCategory.PHONE_SETUP, R.string.setup_bluetooth_title, R.string.setup_bluetooth_body,
            listOf("headset", "headphones", "earbuds", "car", "permission"),
        ),
        SettingItem(
            SettingKey.BATTERY, SettingsCategory.PHONE_SETUP, R.string.setup_battery_title, R.string.setup_battery_body,
            listOf("power", "optimization", "doze", "background", "restriction"),
        ),
        SettingItem(
            SettingKey.BLOCKED_NUMBERS, SettingsCategory.BLOCKED, R.string.blocked_row_title, R.string.blocked_row_body,
            listOf("block", "spam", "unblock", "ban"),
        ),
        SettingItem(
            SettingKey.STORAGE_USE, SettingsCategory.DATA_STORAGE, R.string.data_storage_database_title, R.string.data_storage_intro,
            listOf("storage", "space", "size", "megabytes", "mb", "backup", "usage", "how much", "full"),
        ),
        SettingItem(
            SettingKey.RETENTION_SUGGESTION, SettingsCategory.DATA_STORAGE, R.string.data_storage_suggest_title, R.string.data_storage_suggest_apply,
            listOf("suggested", "recommended", "default", "retention", "delete", "keep"),
        ),
        SettingItem(
            SettingKey.RETENTION_RECORDINGS, SettingsCategory.DATA_STORAGE, R.string.data_storage_recordings_title, R.string.data_storage_recordings_body,
            listOf("retention", "keep", "delete", "audio", "voicemail", "how long", "privacy", "days"),
        ),
        SettingItem(
            SettingKey.RETENTION_TRANSCRIPTS, SettingsCategory.DATA_STORAGE, R.string.data_storage_transcripts_title, R.string.data_storage_transcripts_body,
            listOf("retention", "keep", "delete", "summary", "words", "how long", "privacy", "days"),
        ),
        SettingItem(
            SettingKey.GOOGLE_ACCOUNT, SettingsCategory.ACCOUNT, R.string.setup_account_google, R.string.settings_account_google_body,
            listOf("email", "login", "signed in"),
        ),
        SettingItem(
            SettingKey.CALLER_ID, SettingsCategory.ACCOUNT, R.string.setup_account_caller_id, R.string.settings_caller_id_body,
            listOf("business number", "phone number", "my number"),
        ),
        SettingItem(
            SettingKey.SIGN_OUT, SettingsCategory.ACCOUNT, R.string.setup_sign_out, R.string.setup_sign_out_body,
            listOf("log out", "logout", "sign off", "account"),
        ),
        SettingItem(
            SettingKey.VERSION, SettingsCategory.ABOUT, R.string.settings_version_title, R.string.settings_version_body,
            listOf("update", "upgrade", "build", "release", "about"),
        ),
    )

    fun of(category: SettingsCategory): List<SettingItem> = items.filter { it.category == category }

    fun item(key: SettingKey): SettingItem = items.first { it.key == key }

    /**
     * The settings matching [query], ignoring case and punctuation: every word typed must start a word of the title,
     * the line under it, the category's name or the keywords ("ring" finds "ringtone", not "during"). Matches on the
     * title come first (a title starting with the query before the others), then matches on the keywords or the
     * category, then those found only in the line under the title; each in the order of the list. [text] reads a string
     * resource; [shown] leaves out rows this phone does not have (Full-screen calls before Android 14, for example).
     * A blank query matches nothing.
     */
    fun search(query: String, text: (Int) -> String, shown: (SettingKey) -> Boolean = { true }): List<SettingItem> {
        val words = words(query)
        if (words.isEmpty()) return emptyList()
        return items
            .filter { shown(it.key) }
            .mapNotNull { item ->
                val title = words(text(item.title))
                val named = title + words(text(item.category.title)) + item.keywords.flatMap(::words)
                val all = named + words(text(item.body))
                if (!words.all { w -> all.any { it.startsWith(w) } }) return@mapNotNull null
                val rank = when {
                    title.joinToString(" ").startsWith(words.joinToString(" ")) -> 0
                    words.all { w -> title.any { it.startsWith(w) } } -> 1
                    words.all { w -> named.any { it.startsWith(w) } } -> 2
                    else -> 3
                }
                item to rank
            }
            .sortedBy { it.second }
            .map { it.first }
    }

    private fun words(text: String): List<String> =
        text.lowercase().split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }
}
