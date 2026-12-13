package dev.n8builds.commshub.ui.hours

import dev.n8builds.commshub.data.AppSession
import dev.n8builds.commshub.data.RingHours
import dev.n8builds.commshub.data.RingHoursApi
import dev.n8builds.commshub.data.RingWindow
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
    private val nine = RingWindow(9 * 60, 17 * 60)
    private fun week(vararg windows: RingWindow) = List(7) { windows.toList() }

    private fun hours(takeAll: Boolean = false, days: List<List<RingWindow>> = week(nine), saved: Boolean = true) =
        RingHours(takeAll, days, saved, ringsNow = !takeAll, message = if (takeAll) "The receptionist is taking calls: you turned this on." else "Ringing you now.")

    private class FakeApi : RingHoursApi {
        val gets = ArrayDeque<HubResult<RingHours>>()
        val puts = ArrayDeque<HubResult<RingHours>>()
        val sent = mutableListOf<Pair<Boolean, List<List<RingWindow>>>>()
        override suspend fun get(session: AppSession): HubResult<RingHours> = gets.removeFirst()
        override suspend fun put(session: AppSession, takeAll: Boolean, days: List<List<RingWindow>>): HubResult<RingHours> {
            sent += takeAll to days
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
    fun `refresh shows what the server holds, with nothing to save`() {
        val c = loaded()
        assertEquals(week(nine), c.state.value.days)
        assertFalse(c.state.value.dirty)
        assertEquals(HoursBusy.NONE, c.state.value.busy)
    }

    @Test
    fun `an edit makes a draft that can be saved, and editing back removes it`() {
        val c = loaded()
        val edited = ScheduleEditing.remove(c.state.value.days, 6, 0)
        c.edit(edited)
        assertTrue(c.state.value.dirty)
        assertEquals(edited, c.state.value.days)
        c.edit(week(nine))
        assertFalse(c.state.value.dirty)
        assertNull(c.state.value.draft)
    }

    @Test
    fun `save sends the draft with the saved switch and shows what the server answers`() {
        val c = loaded()
        val edited = ScheduleEditing.remove(c.state.value.days, 6, 0)
        c.edit(edited)
        api.puts += HubResult.Ok(hours(days = edited))
        c.save()
        assertEquals(listOf(false to edited), api.sent)
        assertFalse(c.state.value.dirty)
        assertEquals(edited, c.state.value.server?.days)
    }

    @Test
    fun `a refused save keeps the edits, says so, and the server value is untouched`() {
        val c = loaded()
        val edited = ScheduleEditing.remove(c.state.value.days, 0, 0)
        c.edit(edited)
        api.puts += HubResult.Failed(HubError.Refused("bad_settings", "Monday has a ring window outside the day. Nothing was changed."))
        c.save()
        val state = c.state.value
        assertEquals(week(nine), state.server?.days)
        assertEquals(edited, state.draft)
        assertTrue(state.dirty)
        assertEquals(HoursFailureOf.SAVE, state.failure?.of)
        assertEquals(HoursBusy.NONE, state.busy)
    }

    @Test
    fun `a failed save because of the network keeps everything and can be tried again`() {
        val c = loaded()
        c.edit(ScheduleEditing.remove(c.state.value.days, 0, 0))
        api.puts += HubResult.Failed(HubError.NoNetwork)
        c.save()
        assertEquals(HoursFailureOf.SAVE, c.state.value.failure?.of)
        api.puts += HubResult.Ok(hours(days = c.state.value.days))
        c.save()
        assertNull(c.state.value.failure)
        assertFalse(c.state.value.dirty)
    }

    @Test
    fun `the switch saves at once with the saved week, not the edits`() {
        val c = loaded()
        val edited = ScheduleEditing.remove(c.state.value.days, 0, 0)
        c.edit(edited)
        api.puts += HubResult.Ok(hours(takeAll = true))
        c.setTakeAll(true)
        assertEquals(listOf(true to week(nine)), api.sent)
        assertTrue(c.state.value.server?.takeAll == true)
        // The edits are still unsaved.
        assertEquals(edited, c.state.value.draft)
    }

    @Test
    fun `a refused switch stays where the server has it`() {
        val c = loaded()
        api.puts += HubResult.Failed(HubError.Unreachable)
        c.setTakeAll(true)
        assertFalse(c.state.value.server?.takeAll == true)
        assertEquals(HoursFailureOf.SWITCH, c.state.value.failure?.of)
    }

    @Test
    fun `turning the switch to the value it already has sends nothing`() {
        val c = loaded()
        c.setTakeAll(false)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `a refresh keeps unsaved edits`() {
        val c = loaded()
        val edited = ScheduleEditing.remove(c.state.value.days, 0, 0)
        c.edit(edited)
        api.gets += HubResult.Ok(hours())
        c.refresh()
        assertEquals(edited, c.state.value.draft)
    }

    @Test
    fun `a refresh that finds the server already holding the edits clears the draft`() {
        val c = loaded()
        val edited = ScheduleEditing.remove(c.state.value.days, 0, 0)
        c.edit(edited)
        api.gets += HubResult.Ok(hours(days = edited))
        c.refresh()
        assertNull(c.state.value.draft)
        assertFalse(c.state.value.dirty)
    }

    @Test
    fun `discard returns to the saved week`() {
        val c = loaded()
        c.edit(ScheduleEditing.remove(c.state.value.days, 0, 0))
        c.discard()
        assertEquals(week(nine), c.state.value.days)
    }

    @Test
    fun `a failed first load leaves no value to show and says why`() {
        api.gets += HubResult.Failed(HubError.NoNetwork)
        val c = controller().also { it.refresh() }
        assertNull(c.state.value.server)
        assertNotNull(c.state.value.failure)
        assertEquals(HoursFailureOf.LOAD, c.state.value.failure?.of)
        // Nothing can be edited or saved without a server value.
        c.edit(week(nine))
        c.save()
        assertNull(c.state.value.draft)
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun `a failed refresh keeps the last server value`() {
        val c = loaded()
        api.gets += HubResult.Failed(HubError.Unreachable)
        c.refresh()
        assertEquals(week(nine), c.state.value.server?.days)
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
    }
}
