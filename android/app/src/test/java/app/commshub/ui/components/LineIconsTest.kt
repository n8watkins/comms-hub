package app.commshub.ui.components

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class LineIconsTest {
    private val context = RuntimeEnvironment.getApplication()

    @Test
    fun `the generic tile is always there`() {
        assertNotNull(LineIcons.tile(context, LineIcons.GENERIC))
    }

    @Test
    fun `a set this build does not have has no tile`() {
        assertNull(LineIcons.tile(context, "not-in-this-build"))
        assertNull("asked again", LineIcons.tile(context, "not-in-this-build"))
    }

    /** Checks whatever brand/local/line-icons holds on this computer; nothing in a clean checkout. */
    @Test
    fun `every icon of the deployment's own is a 72 px tile`() {
        val sets = context.assets.list("").orEmpty().filter { it.endsWith("-tile-72.png") }.map { it.removeSuffix("-tile-72.png") }
        for (set in sets) {
            val tile = LineIcons.tile(context, set)
            assertNotNull(set, tile)
            assertEquals(set, 72 to 72, tile!!.width to tile.height)
        }
    }
}
