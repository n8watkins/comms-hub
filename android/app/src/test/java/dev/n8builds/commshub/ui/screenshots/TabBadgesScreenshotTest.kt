package dev.n8builds.commshub.ui.screenshots

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.n8builds.commshub.data.AudioStatus
import dev.n8builds.commshub.data.CallItem
import dev.n8builds.commshub.data.CallKind
import dev.n8builds.commshub.notify.UnreadCounts
import dev.n8builds.commshub.ui.dialer.LocalStartCall
import dev.n8builds.commshub.ui.history.CallListState
import dev.n8builds.commshub.ui.messages.MessageFilter
import dev.n8builds.commshub.ui.messages.MessagesScreen
import dev.n8builds.commshub.ui.shell.MainNavigationBar
import dev.n8builds.commshub.ui.shell.MainTab
import dev.n8builds.commshub.ui.shell.TabChrome
import dev.n8builds.commshub.ui.theme.CommsHubTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.temporal.ChronoUnit

/**
 * The tab bar with the unread badges (Messages: conversations and voicemails not opened yet; Meetings: holds waiting
 * for the owner's OK), drawn to PNGs under `app/build/screenshots` like [ScreenshotTest]. Same small phone at 3x.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w360dp-h780dp-xxhdpi")
class TabBadgesScreenshotTest {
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

    @Composable
    private fun Bar(selected: MainTab, counts: UnreadCounts) {
        Surface(color = MaterialTheme.colorScheme.surface) {
            Box(modifier = Modifier.fillMaxWidth()) { MainNavigationBar(selected = selected, onSelect = {}, badges = counts) }
        }
    }

    @Test fun badges() = shot("tabbar-badges-dark") { Bar(MainTab.CALLS, UnreadCounts(messages = 3, meetings = 1)) }

    @Test fun badgesLight() = shot("tabbar-badges-light", dark = false) { Bar(MainTab.CALLS, UnreadCounts(messages = 3, meetings = 1)) }

    @Test fun badgesOnSelectedTab() = shot("tabbar-badges-selected-dark") { Bar(MainTab.MESSAGES, UnreadCounts(messages = 12, meetings = 2)) }

    @Test fun badgesCapped() = shot("tabbar-badges-capped-dark") { Bar(MainTab.MEETINGS, UnreadCounts(messages = 140, meetings = 100)) }

    @Test fun badgesLargeFont() = shot("tabbar-badges-dark-font1.3", fontScale = 1.3f) { Bar(MainTab.CALLS, UnreadCounts(messages = 27, meetings = 4)) }

    @Test fun noBadges() = shot("tabbar-no-badges-dark") { Bar(MainTab.CALLS, UnreadCounts.NONE) }

    /** The whole Messages screen, to see the badges beside the unread rows they count. */
    @Test fun messagesWithBadges() = shot("tabbar-badges-messages-screen-dark") {
        val now = Instant.now()
        fun call(id: String, kind: CallKind, minutesAgo: Long, name: String?, number: String, gist: String?, transcript: String? = null) = CallItem(
            id = id,
            from = number,
            name = name,
            kind = kind,
            startedAt = now.minus(minutesAgo, ChronoUnit.MINUTES).toString(),
            durationSecs = 64,
            audio = if (kind == CallKind.VOICEMAIL) AudioStatus.READY else AudioStatus.NONE,
            gist = gist,
            isSpam = false,
            seen = false,
            recordingSecs = if (kind == CallKind.VOICEMAIL) 21 else null,
            voicemailTranscript = transcript,
        )
        MessagesScreen(
            state = CallListState(
                items = listOf(
                    call("b1", CallKind.ASSISTANT, 5, "Alex Example", "+15555550101", "Asked for a quote on next week's kitchen job."),
                    call("b2", CallKind.VOICEMAIL, 40, null, "+15555550111", null, "Hi, this is about the delivery window for Thursday."),
                    call("b3", CallKind.ASSISTANT, 95, "Casey Placeholder", "+15555550104", "Wants to book a site walk-through on Friday."),
                ),
                loadedOnce = true,
            ),
            filter = MessageFilter.ALL,
            onFilterChange = {},
            listState = rememberLazyListState(),
            chrome = TabChrome.standard(
                selected = MainTab.MESSAGES,
                onSelect = {},
                setupItemsMissing = 0,
                onOpenSetup = {},
                activeCall = null,
                onReturnToCall = {},
                snackbarHostState = SnackbarHostState(),
                badges = UnreadCounts(messages = 3, meetings = 1),
            ),
            onRefresh = {},
            onLoadMore = {},
            onOpen = {},
        )
    }
}
