package app.commshub.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import app.commshub.R
import java.io.IOException
import java.util.Optional
import java.util.concurrent.ConcurrentHashMap

/**
 * The tile of a line's icon set. The generic one is in the app; a deployment's own are put in at build time from
 * `brand/local/line-icons` (brand/README.md) and found by name.
 */
object LineIcons {
    /** The generic Comms Hub tile's set, as the server names its files (`comms-tile-<size>.png`). */
    const val GENERIC = "comms"

    private val tiles = ConcurrentHashMap<String, Optional<Bitmap>>()

    /** The set's tile (72 px), or null when this build does not have it: the caller shows the line without an icon. */
    fun tile(context: Context, set: String): Bitmap? =
        tiles.getOrPut(set) { Optional.ofNullable(read(context, set)) }.orElse(null)

    private fun read(context: Context, set: String): Bitmap? {
        if (set == GENERIC) return BitmapFactory.decodeResource(context.resources, R.drawable.line_icon_default)
        return try {
            context.assets.open("$set-tile-72.png").use(BitmapFactory::decodeStream)
        } catch (_: IOException) {
            null
        }
    }
}
