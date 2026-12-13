package dev.n8builds.commshub.ui.settings

import androidx.annotation.StringRes
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.RetentionPeriod
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlin.math.roundToLong

/** The words and numbers of Data and storage. Pure, so it is unit tested. */
object DataStorageText {

    private const val MB = 1024.0 * 1024.0

    /**
     * A size the way the screen shows it: megabytes with one decimal under 10 MB ("0.5 MB", never "0.0 MB" for
     * something that is there), whole megabytes up to 1 GB ("48 MB"), then gigabytes with one decimal ("1.2 GB").
     * Binary units, so the backup's 20 MB ceiling reads as "20 MB".
     */
    fun size(bytes: Long): String {
        if (bytes <= 0) return "0 MB"
        val mb = bytes / MB
        return when {
            mb >= 1024 -> "${oneDecimal(mb / 1024)} GB"
            mb >= 10 -> "${mb.roundToLong()} MB"
            else -> "${oneDecimal(mb.coerceAtLeast(0.1))} MB"
        }
    }

    private fun oneDecimal(value: Double): String {
        val tenths = (value * 10).roundToLong()
        return if (tenths % 10 == 0L) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}"
    }

    /** A count with thousands grouped ("4,210"). */
    fun count(n: Int, locale: Locale = Locale.US): String = NumberFormat.getIntegerInstance(locale).format(n)

    /** "Nov 30" this year, "Nov 30, 2025" before it; null when [iso] is not a time. */
    fun day(iso: String?, now: Instant, zone: ZoneId, locale: Locale = Locale.US): String? {
        val at = try {
            Instant.parse(iso ?: return null)
        } catch (_: DateTimeParseException) {
            return null
        }.atZone(zone)
        val pattern = if (at.year == now.atZone(zone).year) "MMM d" else "MMM d, yyyy"
        return DateTimeFormatter.ofPattern(pattern, locale).format(at)
    }

    /** "a", "a and b", "a, b and c". */
    fun join(parts: List<String>, and: String = "and"): String = when (parts.size) {
        0 -> ""
        1 -> parts[0]
        else -> parts.dropLast(1).joinToString(", ") + " $and " + parts.last()
    }

    /** The name of a period as a value ("90 days", "Keep forever"). */
    @StringRes
    fun label(period: RetentionPeriod): Int = when (period) {
        RetentionPeriod.DAYS_30 -> R.string.retention_30d
        RetentionPeriod.DAYS_90 -> R.string.retention_90d
        RetentionPeriod.MONTHS_6 -> R.string.retention_6m
        RetentionPeriod.YEAR_1 -> R.string.retention_1y
        RetentionPeriod.YEARS_2 -> R.string.retention_2y
        RetentionPeriod.FOREVER -> R.string.retention_forever
    }
}
