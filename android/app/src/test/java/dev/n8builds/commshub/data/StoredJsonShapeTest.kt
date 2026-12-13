package dev.n8builds.commshub.data

import com.google.gson.JsonParser
import com.google.gson.annotations.SerializedName
import dev.n8builds.commshub.hub.HubResponses
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Modifier
import java.util.Base64

/**
 * The JSON the app keeps on the phone through Gson reflection, pinned key by key.
 *
 * The release build is shrunk and obfuscated by R8, which renames fields. Gson then only finds a
 * field by its `@SerializedName`, so every field Gson reads or writes by reflection must carry one,
 * and the names must stay the ones already on the owner's phone. These tests fail when a field is
 * added without the annotation, when a JSON name changes, or when a stored copy written by an
 * earlier version no longer loads. Everything else the app parses (server answers, push messages)
 * goes through JsonObject by string key, which R8 does not touch; their parser tests cover them.
 */
class StoredJsonShapeTest {

    private val cipher = FakeCipher()

    private fun seal(json: String) = Base64.getEncoder().encodeToString(cipher.encrypt(json.toByteArray(Charsets.UTF_8)))

    private fun open(stored: String) =
        JsonParser.parseString(String(cipher.decrypt(Base64.getDecoder().decode(stored)), Charsets.UTF_8)).asJsonObject

    @Test
    fun `every field Gson fills by reflection has a SerializedName`() {
        val classes = listOf(
            "dev.n8builds.commshub.data.SessionStore\$StoredSession",
            "dev.n8builds.commshub.data.SessionStore\$StoredCallingToken",
            "dev.n8builds.commshub.data.CallListCache\$Stored",
            "dev.n8builds.commshub.data.CallListCache\$StoredCall",
        )
        for (name in classes) {
            val fields = Class.forName(name).declaredFields.filter { !Modifier.isStatic(it.modifiers) && !it.isSynthetic }
            assertTrue("$name has no fields", fields.isNotEmpty())
            for (field in fields) {
                assertTrue("$name.${field.name} has no @SerializedName", field.isAnnotationPresent(SerializedName::class.java))
            }
        }
    }

    @Test
    fun `the session is stored under its fixed JSON names`() {
        val kv = MemoryStore()
        SessionStore(cipher, kv).save(TEST_SESSION)
        val json = open(kv.values.getValue("session.v2"))
        assertEquals(setOf("version", "token", "deviceId", "email", "businessNumber"), json.keySet())
        assertEquals(2, json.get("version").asInt)
        assertEquals(TEST_SESSION.deviceId, json.get("deviceId").asString)
    }

    @Test
    fun `a session written by an earlier build still loads`() {
        val kv = MemoryStore()
        kv.values["session.v2"] = seal(
            """{"version":2,"token":"${TEST_SESSION.token}","deviceId":"dev-1","email":"owner@example.test","businessNumber":"+15555550100"}""",
        )
        assertEquals(TEST_SESSION, SessionStore(cipher, kv).load())
    }

    @Test
    fun `a pending revoke uses the session shape`() {
        val kv = MemoryStore()
        kv.values["pending_revoke.v2"] = seal(
            """{"version":2,"token":"${TEST_SESSION.token}","deviceId":"dev-1","email":"owner@example.test","businessNumber":"+15555550100"}""",
        )
        assertEquals(TEST_SESSION, SessionStore(cipher, kv).pendingRevoke)
    }

    @Test
    fun `the calling token is stored under its fixed JSON names and loads back`() {
        val kv = MemoryStore()
        SessionStore(cipher, kv).saveCallingToken(CallingToken("aaa.bbb.ccc", 1_234L))
        val json = open(kv.values.getValue("calling_token.v2"))
        assertEquals(setOf("version", "token", "expiresAtMillis"), json.keySet())

        val earlier = MemoryStore()
        earlier.values["calling_token.v2"] = seal("""{"version":2,"token":"aaa.bbb.ccc","expiresAtMillis":1234}""")
        assertEquals(CallingToken("aaa.bbb.ccc", 1_234L), SessionStore(cipher, earlier).loadCallingToken())
    }

    @Test
    fun `the saved call list is stored under its fixed JSON names`() {
        val kv = MemoryStore()
        val call = CallItem(
            id = "c1", from = "+15555550100", name = "Test Contact", kind = CallKind.VOICEMAIL,
            startedAt = "2026-01-02T15:04:05Z", durationSecs = 12, audio = AudioStatus.READY, gist = "g",
            isSpam = false, seen = false, recordingSecs = 9, voicemailTranscript = "not kept",
        )
        CallListCache(cipher, kv).save("dev-1", listOf(call))
        val json = open(kv.values.getValue(CallListCache.KEY))
        assertEquals(setOf("version", "deviceId", "calls"), json.keySet())
        val stored = json.getAsJsonArray("calls").single().asJsonObject
        assertEquals(
            setOf("id", "from", "name", "kind", "startedAt", "durationSecs", "audio", "gist", "isSpam", "seen", "recordingSecs"),
            stored.keySet(),
        )
        // Enums are kept by their constant name, which R8 leaves alone (it is a string in the code).
        assertEquals("VOICEMAIL", stored.get("kind").asString)
        assertEquals("READY", stored.get("audio").asString)
    }

    @Test
    fun `a call list written by an earlier build still loads, items typed`() {
        val kv = MemoryStore()
        kv.values[CallListCache.MESSAGES_KEY] = seal(
            """{"version":1,"deviceId":"dev-1","calls":[{"id":"c1","from":"+15555550100","name":"Test Contact",""" +
                """"kind":"VOICEMAIL","startedAt":"2026-01-02T15:04:05Z","durationSecs":12,"audio":"READY","gist":"g",""" +
                """"isSpam":false,"seen":false,"recordingSecs":9}]}""",
        )
        val loaded = CallListCache(cipher, kv, CallListCache.MESSAGES_KEY).load("dev-1")
        assertEquals(
            listOf(
                CallItem(
                    id = "c1", from = "+15555550100", name = "Test Contact", kind = CallKind.VOICEMAIL,
                    startedAt = "2026-01-02T15:04:05Z", durationSecs = 12, audio = AudioStatus.READY, gist = "g",
                    isSpam = false, seen = false, recordingSecs = 9,
                ),
            ),
            loaded,
        )
    }

    @Test
    fun `request bodies built with Gson are maps with literal keys`() {
        assertEquals("""{"to":"+15555550100","text":"hi"}""", HubResponses.json(mapOf("to" to "+15555550100", "text" to "hi")))
    }
}
