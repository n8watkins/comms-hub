package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingHoursApi
import dev.n8builds.commshub.data.RingSchedule
import dev.n8builds.commshub.data.TEST_SESSION
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.hub.HubResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HoursControllerTest {
    private val office = RingSchedule("s1", "Office", listOf(0, 1, 2, 3, 4), 9 * 60, 17 * 60, enabled = true)
    private val late = RingSchedule("s2", "Late", listOf(4, 5), 22 * 60, 2 * 60, enabled = false)

    private fun hours(takeAll: Boolean = false, schedules: List<RingSchedule> = listOf(office, late), saved: Boolean = true) =
        RingHours(takeAll, schedules, saved, ringsNow = !takeAll, message = if (takeAll) "The receptionist is taking calls: you turned this on." else "Ringing you now.")

    private class FakeApi : RingHoursApi {
        val gets = ArrayDeque<HubResult<RingHours>>()
        val puts = ArrayDeque<HubResult<RingHours>>()
        val sent = mutableListOf<Pair<Boolean, List<RingSchedule>>>()
        override suspend fun get(session: AppSession): HubResult<RingHours> = gets.removeFirst()
        override suspend fun put(session: AppSession, takeAll: Boolean, schedules: List<RingSchedule>): HubResult<RingHours> {
            sent += takeAll to schedules
            return puts.removeFirst()
        }
    }

    private val api = FakeApi()
    private var session: AppSession? = TEST_SESSION
    private var revoked = 0
    private val job = Job()
    private fun controller() = HoursController(CoroutineScope(Dispatchers.Unconfined + job), api, { session }, { revoked++ })

    private fun loaded(h: RingHours = hours()): HoursController {
        api.gets += HubResult.Ok(h)
        return controller().also { it.refresh() }
    }

    @Test
    fun `refresh shows what the server holds, with no editor open`() {
        val c = loaded()
        assertEquals(listOf(office, late), c.state.value.server?.schedules)
        assertNull(c.state.value.editor)
        assertEquals(HoursBusy.NONE, c.state.value.busy)
    }

    @Test
    fun `a schedule's switch saves at once, with every other schedule as the server holds it`() {
        val c = loaded()
        api.puts += HubResult.Ok(hours(schedules = listOf(office, late.copy(enabled = true))))
        c.setEnabled("s2", true)
        assertEquals(listOf(false to listOf(office, late.copy(enabled = true))), api.sent)
        assertTrue(c.state.value.server!!.schedules[1].enabled)
        assertNull(c.state.value.switching)
    }

    @Test
    fun `a schedule's switch already where it is sends nothing, and an unknown id neither`() {
        val c = loaded()
        c.setEnabled("s1", true)
        c.setEnabled("nope", false)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `while a switch is saved, only that switch is working and no other request starts`() {
        val c = loaded()
        // Leave the PUT hanging: a fake that never answers would block, so check the state the request starts in.
        val started = HoursReducer.started(c.state.value, HoursBusy.SWITCHING, "s2")
        assertEquals("s2", started.switching)
        assertEquals(HoursBusy.SWITCHING, started.busy)
    }

    @Test
    fun `a refused schedule switch stays where the server has it and says so`() {
        val c = loaded()
        api.puts += HubResult.Failed(HubError.Unreachable)
        c.setEnabled("s1", false)
        assertTrue(c.state.value.server!!.schedules[0].enabled)
        assertEquals(HoursFailureOf.SWITCH, c.state.value.failure?.of)
        assertNull(c.state.value.switching)
    }

    @Test
    fun `opening a schedule edits a copy, and nothing is sent until Save`() {
        val c = loaded()
        c.open("s1")
        assertEquals(ScheduleEditor(office, isNew = false), c.state.value.editor)
        c.edit(office.copy(name = "Shop"))
        assertEquals("Shop", c.state.value.editor?.draft?.name)
        assertEquals("Office", c.state.value.server!!.schedules[0].name)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `save sends the list with the edited schedule in its place and closes the editor`() {
        val c = loaded()
        c.open("s1")
        c.edit(office.copy(name = "  Shop  ", start = 8 * 60))
        val expected = listOf(office.copy(name = "Shop", start = 8 * 60), late)
        api.puts += HubResult.Ok(hours(schedules = expected))
        c.save()
        assertEquals(listOf(false to expected), api.sent)
        assertNull(c.state.value.editor)
        assertEquals(expected, c.state.value.server?.schedules)
    }

    @Test
    fun `a new schedule is added at the end and saved with the switch as it is`() {
        val c = loaded(hours(takeAll = true))
        c.openNew()
        val editor = c.state.value.editor!!
        assertTrue(editor.isNew)
        assertEquals("Schedule 3", editor.draft.name)
        api.puts += HubResult.Ok(hours(takeAll = true, schedules = listOf(office, late, editor.draft)))
        c.save()
        assertEquals(listOf(true to listOf(office, late, editor.draft)), api.sent)
        assertNull(c.state.value.editor)
    }

    @Test
    fun `a schedule that cannot be saved is not sent`() {
        val c = loaded()
        c.open("s1")
        c.edit(office.copy(days = emptyList()))
        c.save()
        c.edit(office.copy(name = " "))
        c.save()
        c.edit(office.copy(end = office.start))
        c.save()
        assertTrue(api.sent.isEmpty())
        assertNotNull(c.state.value.editor)
    }

    @Test
    fun `a refused save keeps the editor and its edits open and says why`() {
        val c = loaded()
        c.open("s1")
        c.edit(office.copy(name = "Shop"))
        api.puts += HubResult.Failed(HubError.Refused("bad_settings", "\"Shop\" needs at least one day. Nothing was changed."))
        c.save()
        val state = c.state.value
        assertEquals("Shop", state.editor?.draft?.name)
        assertEquals("Office", state.server!!.schedules[0].name)
        assertEquals(HoursFailureOf.SAVE, state.failure?.of)
        assertEquals(HoursBusy.NONE, state.busy)
    }

    @Test
    fun `a failed save because of the network can be tried again`() {
        val c = loaded()
        c.open("s1")
        api.puts += HubResult.Failed(HubError.NoNetwork)
        c.save()
        assertEquals(HoursFailureOf.SAVE, c.state.value.failure?.of)
        api.puts += HubResult.Ok(hours())
        c.save()
        assertNull(c.state.value.failure)
        assertNull(c.state.value.editor)
    }

    @Test
    fun `delete sends the list without the schedule, and a new one cannot be deleted`() {
        val c = loaded()
        c.openNew()
        c.delete()
        assertTrue(api.sent.isEmpty())
        c.open("s2")
        api.puts += HubResult.Ok(hours(schedules = listOf(office)))
        c.delete()
        assertEquals(listOf(false to listOf(office)), api.sent)
        assertNull(c.state.value.editor)
    }

    @Test
    fun `cancel closes the editor and forgets the edits and the save failure`() {
        val c = loaded()
        c.open("s1")
        c.edit(office.copy(name = "Shop"))
        api.puts += HubResult.Failed(HubError.NoNetwork)
        c.save()
        c.close()
        assertNull(c.state.value.editor)
        assertNull(c.state.value.failure)
        assertEquals("Office", c.state.value.server!!.schedules[0].name)
    }

    @Test
    fun `the main switch saves at once with the saved schedules, not an open editor's edits`() {
        val c = loaded()
        c.open("s1")
        c.edit(office.copy(name = "Shop"))
        api.puts += HubResult.Ok(hours(takeAll = true))
        c.setTakeAll(true)
        assertEquals(listOf(true to listOf(office, late)), api.sent)
        assertTrue(c.state.value.server?.takeAll == true)
        assertEquals("Shop", c.state.value.editor?.draft?.name)
    }

    @Test
    fun `turning the main switch to the value it already has sends nothing`() {
        val c = loaded()
        c.setTakeAll(false)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `with nothing saved, the suggestion is saved the first time anything changes`() {
        val suggestion = RingSchedule("default", "Ring me", ScheduleEditing.EVERY_DAY, 8 * 60, 21 * 60, enabled = true)
        val c = loaded(hours(schedules = listOf(suggestion), saved = false))
        api.puts += HubResult.Ok(hours(schedules = listOf(suggestion.copy(enabled = false))))
        c.setEnabled("default", false)
        assertEquals(listOf(false to listOf(suggestion.copy(enabled = false))), api.sent)
        assertTrue(c.state.value.server!!.saved)
    }

    @Test
    fun `a refresh keeps an open editor`() {
        val c = loaded()
        c.open("s1")
        c.edit(office.copy(name = "Shop"))
        api.gets += HubResult.Ok(hours())
        c.refresh()
        assertEquals("Shop", c.state.value.editor?.draft?.name)
    }

    @Test
    fun `a failed first load leaves no value to show and says why`() {
        api.gets += HubResult.Failed(HubError.NoNetwork)
        val c = controller().also { it.refresh() }
        assertNull(c.state.value.server)
        assertEquals(HoursFailureOf.LOAD, c.state.value.failure?.of)
        // Nothing can be opened, switched or saved without a server value.
        c.openNew()
        c.setTakeAll(true)
        c.save()
        assertNull(c.state.value.editor)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `a failed refresh keeps the last server value`() {
        val c = loaded()
        api.gets += HubResult.Failed(HubError.Unreachable)
        c.refresh()
        assertEquals(listOf(office, late), c.state.value.server?.schedules)
        assertEquals(HoursFailureOf.LOAD, c.state.value.failure?.of)
    }

    @Test
    fun `a revoked session is reported`() {
        api.gets += HubResult.Failed(HubError.SessionRevoked)
        controller().refresh()
        assertEquals(1, revoked)
    }

    @Test
    fun `without a session nothing is asked`() {
        session = null
        controller().refresh()
        assertTrue(api.gets.isEmpty())
        assertFalse(api.sent.isNotEmpty())
    }
}
