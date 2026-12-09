package dev.n8builds.commshub.data

/**
 * The owner's choices in Settings. Plain values, not secrets, so nothing here is encrypted.
 * The choices survive sign-out: they are about this phone, not the account.
 */
class AppSettings(private val store: KeyValueStore) {

    /** "Stay connected in the background". On unless the owner turned it off. */
    var stayConnected: Boolean
        get() = store.getString(KEY_STAY_CONNECTED) != OFF
        set(value) {
            if (value) store.remove(KEY_STAY_CONNECTED) else store.putString(KEY_STAY_CONNECTED, OFF)
        }

    private companion object {
        const val KEY_STAY_CONNECTED = "stay_connected"
        const val OFF = "off"
    }
}
