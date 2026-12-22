package app.commshub.data

import app.commshub.hub.HubError
import app.commshub.hub.HubResult
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Fake lines: the ids and icon files are the server's (worker/src/lines.ts); the digits are made up. */
internal val MAIN_LINE = LineInfo("main", "My line", "0100", "comms", isDefault = true)
internal val SECOND_LINE = LineInfo("second", "Second line", "0188", "comms")

class LinesParserTest {

    private val mainJson = """
        {"id":"main","name":"My line","numberLast4":"0100","isDefault":true,
         "icon":{"x1":"https://example.test/brand/comms-tile-48.png","x2":"https://example.test/brand/comms-tile-96.png","x3":"https://example.test/brand/comms-tile-144.png"}}
    """.trimIndent()
    private val secondJson = """
        {"id":"second","name":"Second line","numberLast4":"0188",
         "icon":{"x1":"https://example.test/brand/comms-tile-48.png","x2":"https://example.test/brand/comms-tile-96.png","x3":"https://example.test/brand/comms-tile-144.png"}}
    """.trimIndent()

    private fun element(json: String) = com.google.gson.JsonParser.parseString(json)

    @Test
    fun `reads the line of an item with its icon set and digits`() {
        assertEquals(MAIN_LINE, LinesParser.line(element(mainJson)))
        assertEquals(SECOND_LINE, LinesParser.line(element(secondJson)))
    }

    @Test
    fun `a line without an icon still reads, and shows by name`() {
        val line = LinesParser.line(element("""{"id":"third","name":"Third line","numberLast4":"0123","icon":null}"""))!!
        assertNull(line.icon)
        assertEquals("0123", line.numberLast4)
    }

    @Test
    fun `an icon of the deployment's own reads as its set's name`() {
        val line = LinesParser.line(element("""{"id":"x","name":"X","icon":{"x1":"https://example.test/brand/my-shop-tile-24.png"}}"""))!!
        assertEquals("my-shop", line.icon)
    }

    @Test
    fun `an icon address that names no tile reads as no icon`() {
        for (file in listOf("logo.png", "-tile-24.png", "a/..-tile-24.png", "x-tile-24.svg", "")) {
            val line = LinesParser.line(element("""{"id":"x","name":"X","icon":{"x1":"https://example.test/brand/$file"}}"""))!!
            assertNull(file, line.icon)
        }
    }

    @Test
    fun `missing or unreadable lines are null, never a crash`() {
        assertNull(LinesParser.line(null))
        assertNull(LinesParser.line(element("null")))
        assertNull(LinesParser.line(element("\"main\"")))
        assertNull(LinesParser.line(element("""{"name":"No id"}""")))
        assertNull(LinesParser.line(element("""{"id":"Bad Id!","name":"X"}""")))
        assertNull(LinesParser.line(element("""{"id":"ok"}""")))
    }

    @Test
    fun `digits that are not four digits are dropped`() {
        assertNull(LinesParser.line(element("""{"id":"a","name":"A","numberLast4":"+15555550100"}"""))!!.numberLast4)
        assertNull(LinesParser.line(element("""{"id":"a","name":"A","numberLast4":"12"}"""))!!.numberLast4)
    }

    @Test
    fun `the lines list reads in server order and skips an unreadable row`() {
        val body = """{"lines":[$mainJson,{"bogus":true},$secondJson]}"""
        assertEquals(listOf(MAIN_LINE, SECOND_LINE), LinesParser.list(body))
        assertNull(LinesParser.list("""{"nope":1}"""))
        assertNull(LinesParser.list("not json"))
        assertNull(LinesParser.list(null))
    }

    @Test
    fun `a call carries its line, and a call without one has none`() {
        val body = """
            {"calls":[
              {"id":"call-1","from":"+15555550101","kind":"human","startedAt":"2026-01-02T15:04:05.000Z","line":$secondJson},
              {"id":"call-2","from":"+15555550102","kind":"missed","startedAt":"2026-01-02T15:00:05.000Z"}
            ],"nextCursor":null}
        """.trimIndent()
        val page = CallHistoryParser.page(body)!!
        assertEquals(SECOND_LINE, page.calls[0].line)
        assertNull(page.calls[1].line)
    }
}

class LineVisibilityTest {

    @Test
    fun `nothing is shown while the app knows of no line or one line`() {
        assertFalse(LineVisibility.show(SECOND_LINE, emptyList()))
        assertFalse(LineVisibility.show(SECOND_LINE, listOf(MAIN_LINE)))
        assertFalse(LineVisibility.hasChoice(emptyList()))
        assertFalse(LineVisibility.hasChoice(listOf(MAIN_LINE)))
    }

    @Test
    fun `a line is shown once there are two or more`() {
        assertTrue(LineVisibility.show(SECOND_LINE, listOf(MAIN_LINE, SECOND_LINE)))
        assertTrue(LineVisibility.hasChoice(listOf(MAIN_LINE, SECOND_LINE)))
    }

    @Test
    fun `an item with no line shows nothing even with two lines`() {
        assertFalse(LineVisibility.show(null, listOf(MAIN_LINE, SECOND_LINE)))
    }
}

class FromLineTest {
    private val both = listOf(MAIN_LINE, SECOND_LINE)

    @Test
    fun `the picker starts on the default line`() {
        assertEquals(MAIN_LINE, FromLine.selected(both, picked = null))
        assertEquals("main", FromLine.header(both, picked = null, requested = null))
    }

    @Test
    fun `the owner's pick wins over the default`() {
        assertEquals(SECOND_LINE, FromLine.selected(both, picked = "second"))
        assertEquals("second", FromLine.header(both, picked = "second", requested = null))
    }

    @Test
    fun `a pick that no longer exists falls back to the default`() {
        assertEquals(MAIN_LINE, FromLine.selected(both, picked = "gone"))
    }

    @Test
    fun `calling back defaults to the line the call came in on, over the picker`() {
        assertEquals("second", FromLine.header(both, picked = "main", requested = "second"))
    }

    @Test
    fun `a requested line the app does not know is still sent, so the server can refuse it`() {
        assertEquals("brand-new", FromLine.header(both, picked = null, requested = "brand-new"))
    }

    @Test
    fun `with one line or none there is no choice and no header`() {
        assertNull(FromLine.selected(listOf(MAIN_LINE), null))
        assertNull(FromLine.header(listOf(MAIN_LINE), "main", "second"))
        assertNull(FromLine.header(emptyList(), null, null))
    }

    @Test
    fun `the header name is the one the server reads`() {
        assertEquals("X-Hub-Line", FromLine.HEADER)
    }

    @Test
    fun `text names the line and its digits`() {
        assertEquals("Second line 0188", LineText.nameAndDigits(SECOND_LINE))
        assertEquals("Plain", LineText.nameAndDigits(LineInfo("p", "Plain", null, null)))
    }
}

class RingingParserTest {
    private fun ringing(from: String, line: String) =
        """{"id":"s-$from","from":"$from","callerIdName":null,"receivedAt":"2026-01-02T15:04:05.000Z","line":{"id":"$line","name":"$line","numberLast4":"0188"}}"""

    @Test
    fun `finds the line of the call ringing from this number`() {
        val body = """{"calls":[${ringing("+15555550101", "main")},${ringing("+15555550102", "second")}]}"""
        assertEquals("second", RingingParser.lineOf(body, "+15555550102"))
        assertEquals("main", RingingParser.lineOf(body, "+15555550101"))
    }

    @Test
    fun `no match, no line, or a bad body is null`() {
        val body = """{"calls":[${ringing("+15555550101", "main")}]}"""
        assertNull(RingingParser.lineOf(body, "+15555550199"))
        assertNull(RingingParser.lineOf("""{"calls":[{"id":"s","from":"+15555550101"}]}""", "+15555550101"))
        assertNull(RingingParser.lineOf("nope", "+15555550101"))
        assertNull(RingingParser.lineOf(null, null))
    }

    @Test
    fun `with no caller number only a lone ringing call is used`() {
        val one = """{"calls":[${ringing("+15555550101", "second")}]}"""
        val two = """{"calls":[${ringing("+15555550101", "second")},${ringing("+15555550102", "main")}]}"""
        assertEquals("second", RingingParser.lineOf(one, null))
        assertNull(RingingParser.lineOf(two, null))
    }
}

class LineDirectoryTest {
    private class FakeLinesApi(var answer: HubResult<List<LineInfo>>) : LinesApi {
        override suspend fun lines(session: AppSession) = answer
    }

    private val cipher = FakeCipher()
    private val store = MemoryStore()

    private fun directory(api: LinesApi) = LineDirectory(api, cipher, store)

    @Test
    fun `starts empty, then holds the server's lines and keeps an encrypted copy`() = runBlocking {
        val dir = directory(FakeLinesApi(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE))))
        assertTrue(dir.lines.value.isEmpty())
        assertTrue(dir.refresh(TEST_SESSION))
        assertEquals(listOf(MAIN_LINE, SECOND_LINE), dir.lines.value)
        // A new directory (the app restarting, or a call waking it) reads the saved copy before any request.
        assertEquals(listOf(MAIN_LINE, SECOND_LINE), directory(FakeLinesApi(HubResult.Failed(HubError.NoNetwork))).lines.value)
        assertFalse(store.values.values.any { it.contains("second") })
    }

    @Test
    fun `a failed refresh keeps the lines it has`() = runBlocking {
        val api = FakeLinesApi(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE)))
        val dir = directory(api)
        dir.refresh(TEST_SESSION)
        api.answer = HubResult.Failed(HubError.NoNetwork)
        assertFalse(dir.refresh(TEST_SESSION))
        assertEquals(2, dir.lines.value.size)
    }

    @Test
    fun `the from pick is kept, and sign out forgets everything`() = runBlocking {
        val dir = directory(FakeLinesApi(HubResult.Ok(listOf(MAIN_LINE, SECOND_LINE))))
        dir.refresh(TEST_SESSION)
        assertEquals("main", dir.headerFor(null))
        dir.pick("second")
        assertEquals(SECOND_LINE, dir.selected())
        assertEquals("second", dir.headerFor(null))
        assertEquals("main", dir.headerFor("main"))
        dir.clear()
        assertTrue(dir.lines.value.isEmpty())
        assertNull(dir.headerFor(null))
        assertTrue(store.values.isEmpty())
        assertTrue(directory(FakeLinesApi(HubResult.Failed(HubError.NoNetwork))).lines.value.isEmpty())
    }

    @Test
    fun `a single line gives no header`() = runBlocking {
        val dir = directory(FakeLinesApi(HubResult.Ok(listOf(MAIN_LINE))))
        dir.refresh(TEST_SESSION)
        assertNull(dir.headerFor(null))
        assertNull(dir.selected())
    }
}
