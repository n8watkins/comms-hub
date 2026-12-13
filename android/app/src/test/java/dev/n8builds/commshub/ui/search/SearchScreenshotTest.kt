package dev.n8builds.commshub.ui.search

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.hub.HubError
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * Renders the search screen with obviously fake data to PNGs under `app/build/screenshots`. Nothing is compared; a test
 * fails only when a screen cannot be drawn. Names are made up and numbers are in the 555-01xx range.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class SearchScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private fun shot(name: String, fontScale: Float = 1f, dark: Boolean = true, content: @Composable () -> Unit) {
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CommsHubTheme(dark = dark, dynamicColor = false) {
                    CompositionLocalProvider(LocalStartCall provides {}) { content() }
                }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/$name.png")
    }

    private fun ago(days: Long, hours: Long = 0, minutes: Long = 0): String {
        val zone = ZoneId.systemDefault()
        val startOfToday = Instant.now().atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
        return startOfToday.minus(days, ChronoUnit.DAYS).plus(hours, ChronoUnit.HOURS).plus(minutes, ChronoUnit.MINUTES).toString()
    }

    private fun hit(id: String, who: String, at: String, kind: SearchKind, where: SearchWhere, text: String, match: String) =
        SearchHit(id, who, at, kind, where, SearchSnippet(text, text.indexOf(match, ignoreCase = true), text.indexOf(match, ignoreCase = true) + match.length))

    private val mixed = listOf(
        hit("c1", "Alex Example", ago(0, 9, 12), SearchKind.RECEPTIONIST, SearchWhere.SUMMARY, "Asked for a kitchen quote for a small remodel and wants a walkthrough on Friday.", "kitchen quote"),
        hit("c2", "(555) 555-0102", ago(1, 18, 39), SearchKind.VOICEMAIL, SearchWhere.VOICEMAIL, "...it is Dana about the kitchen quote you sent last week, please call me back when you can.", "kitchen quote"),
        hit("c3", "Blake Sample", ago(1, 11, 20), SearchKind.RECEPTIONIST, SearchWhere.CONVERSATION, "I need a kitchen quote for my cabinets, ideally before the end of the month.", "kitchen quote"),
        hit("c4", "Kitchen Quote Depot", ago(3, 13, 44), SearchKind.ANSWERED, SearchWhere.NAME, "Kitchen Quote Depot", "kitchen quote"),
        hit("c5", "Casey Placeholder", ago(12, 10, 15), SearchKind.OUTGOING, SearchWhere.SUMMARY, "...you called to confirm the kitchen quote and the start date.", "kitchen quote"),
        hit("c6", "(555) 555-0106", ago(20, 8, 2), SearchKind.MISSED, SearchWhere.NUMBER, "(555) 555-0106", "555-0106"),
    )

    @Composable
    private fun Screen(query: String, state: SearchState, focus: Boolean = false) {
        SearchScreen(query = query, state = state, onQueryChange = {}, onBack = {}, onOpen = {}, onRetry = {}, onLoadMore = {}, focusField = focus)
    }

    private val results = SearchState(phase = SearchPhase.RESULTS, query = "kitchen quote", hits = mixed, nextCursor = "next")

    @Test fun resultsDark() = shot("search-results-dark") { Screen("kitchen quote", results) }

    @Test fun resultsLargeFont() = shot("search-results-dark-font1.3", fontScale = 1.3f) { Screen("kitchen quote", results) }

    @Test fun resultsLight() = shot("search-results-light", dark = false) { Screen("kitchen quote", results) }

    @Test fun nothingFound() = shot("search-nothing-dark") { Screen("zebra", SearchState(phase = SearchPhase.NO_MATCH, query = "zebra")) }

    @Test fun tooShort() = shot("search-too-short-dark") { Screen("k", SearchState()) }

    @Test fun failed() = shot("search-failed-dark") { Screen("kitchen", SearchState(phase = SearchPhase.FAILED, query = "kitchen", error = HubError.Unreachable)) }

    @Test fun searching() = shot("search-searching-dark") { Screen("kitchen q", SearchState(phase = SearchPhase.SEARCHING, query = "kitchen q")) }
}
