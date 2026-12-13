package dev.n8builds.commshub.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The answers of worker/src/api/settings.ts (retention), worker/src/api/router.ts (storage) and api/people.ts (delete). */
class DataStorageParserTest {

    @Test
    fun `reads the retention answer, unchosen and chosen`() {
        val unset = DataStorageParser.retention(
            """{"retention":{"recordings":"forever","transcripts":"forever","chosen":false,"updatedAt":null,
               "recommended":{"recordings":"90d","transcripts":"1y"},"choices":[{"id":"30d","label":"30 days"}],"logDays":30}}""",
        )
        assertEquals(RetentionSettings(RetentionPeriod.FOREVER, RetentionPeriod.FOREVER, chosen = false), unset)

        val set = DataStorageParser.retention("""{"retention":{"recordings":"6m","transcripts":"2y","chosen":true,"recommended":{"recordings":"30d","transcripts":"90d"}}}""")
        assertEquals(RetentionSettings(RetentionPeriod.MONTHS_6, RetentionPeriod.YEARS_2, true, RetentionPeriod.DAYS_30, RetentionPeriod.DAYS_90), set)
    }

    @Test
    fun `a retention answer with an unknown period or no chosen flag is not read`() {
        assertNull(DataStorageParser.retention("""{"retention":{"recordings":"5d","transcripts":"1y","chosen":true}}"""))
        assertNull(DataStorageParser.retention("""{"retention":{"recordings":"90d","transcripts":"1y"}}"""))
        assertNull(DataStorageParser.retention("""{"settings":{}}"""))
        assertNull(DataStorageParser.retention("not json"))
    }

    @Test
    fun `a missing suggestion falls back to 90 days and 1 year`() {
        val r = DataStorageParser.retention("""{"retention":{"recordings":"forever","transcripts":"forever","chosen":false}}""")!!
        assertEquals(RetentionPeriod.DAYS_90, r.recommendedRecordings)
        assertEquals(RetentionPeriod.YEAR_1, r.recommendedTranscripts)
    }

    @Test
    fun `reads the storage answer`() {
        val s = DataStorageParser.storage(
            """{"storage":{"database":{"bytes":524288,"backupLimitBytes":20971520,"percentOfBackupLimit":2.5,"attention":false},
               "calls":{"count":48,"oldest":"2026-11-30T18:00:00.000Z"},
               "recordings":{"count":12,"bytes":50331648,"oldest":"2026-12-01T18:00:00.000Z"},
               "transcripts":{"count":30,"oldest":null},"measuredAt":"2026-12-13T18:00:00.000Z"}}""",
        )
        assertEquals(StorageUse(524288, 20971520, false, 48, 12, 50331648, 30, "2026-11-30T18:00:00.000Z"), s)
    }

    @Test
    fun `a database size the server could not tell reads as null`() {
        val s = DataStorageParser.storage(
            """{"storage":{"database":{"bytes":null,"backupLimitBytes":20971520,"attention":false},"calls":{"count":0,"oldest":null},
               "recordings":{"count":0,"bytes":0,"oldest":null},"transcripts":{"count":0,"oldest":null}}}""",
        )!!
        assertNull(s.databaseBytes)
        assertNull(s.oldest)
    }

    @Test
    fun `a storage answer without its parts is not read`() {
        assertNull(DataStorageParser.storage("""{"storage":{"database":{"bytes":1,"backupLimitBytes":20971520}}}"""))
        assertNull(DataStorageParser.storage("""{"storage":{"database":{"bytes":1,"backupLimitBytes":0},"calls":{},"recordings":{},"transcripts":{}}}"""))
    }

    @Test
    fun `reads the preview`() {
        assertEquals(
            RetentionPreview(14, 2048, 3),
            DataStorageParser.preview("""{"preview":{"recordings":{"count":14,"bytes":2048},"transcripts":{"count":3},"recordingsCutoff":"x"}}"""),
        )
        assertNull(DataStorageParser.preview("""{"preview":{"recordings":{"bytes":1},"transcripts":{"count":3}}}"""))
    }

    @Test
    fun `reads what a person delete removed`() {
        assertEquals(
            PersonDeletion(calls = 4, recordings = 2, transcripts = 3, texts = 0, meetings = 1, upcomingMeetingsKept = 1, done = true),
            DataStorageParser.deletion(
                """{"deletion":{"removed":{"calls":4,"recordings":2,"transcripts":3,"texts":0,"meetings":1},"kept":{"upcomingMeetings":1},"done":true}}""",
            ),
        )
        assertNull(DataStorageParser.deletion("""{"deletion":{"removed":{"calls":4}}}"""))
    }

    @Test
    fun `the save body carries the two ids`() {
        assertEquals("""{"recordings":"90d","transcripts":"forever"}""", DataStorageParser.saveBody(RetentionPeriod.DAYS_90, RetentionPeriod.FOREVER))
    }

    @Test
    fun `every period id is one the server knows`() {
        assertEquals(listOf("30d", "90d", "6m", "1y", "2y", "forever"), RetentionPeriod.entries.map { it.id })
    }
}
