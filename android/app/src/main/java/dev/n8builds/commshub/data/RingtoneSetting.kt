package dev.n8builds.commshub.data

/**
 * The ringtone the owner chose for business calls in Settings, as the ringtone picker's URI text.
 * Null means "the phone's default ringtone", which follows the phone's own setting when it changes.
 * Kept in the plain settings file: it is a choice about this phone, not a secret.
 */
class RingtoneSetting(private val store: KeyValueStore) {

    var uri: String?
        get() = store.getString(KEY)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) store.remove(KEY) else store.putString(KEY, value)
        }

    private companion object {
        const val KEY = "ringtone_uri"
    }
}
