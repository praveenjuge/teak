package com.praveenjuge.teak.feature.library

import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import com.praveenjuge.teak.core.model.LinkPrice
import com.praveenjuge.teak.core.data.repository.PagedCards
import com.praveenjuge.teak.core.designsystem.theme.TeakTheme
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardSort
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.HighlightMatch
import com.praveenjuge.teak.core.model.LibraryFilters
import com.praveenjuge.teak.core.model.UiText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertTrue

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class LibraryScreenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun show(state: LibraryUiState, actions: LibraryActions) {
        composeRule.setContent {
            TeakTheme {
                LibraryScreen(state = state, searchState = TextFieldState(), selectedCardId = null, actions = actions)
            }
        }
    }

    @Test
    fun `the search field suggests Exclude and OR, and a pick writes into the search`() {
        val search = TextFieldState("design -")
        composeRule.setContent {
            TeakTheme {
                LibraryScreen(state = LibraryUiState(paged = PagedCards(isLoading = false)), searchState = search, selectedCardId = null, actions = LibraryActions())
            }
        }
        composeRule.onNode(hasSetTextAction()).performClick()

        composeRule.onNodeWithText("Exclude").assertExists()
        composeRule.onNodeWithText("Leave out cards with a tag").assertExists()
        composeRule.onNodeWithText("-tag:").performClick()
        composeRule.runOnIdle { assertEquals("design -tag:", search.text.toString()) }

        composeRule.runOnIdle { search.edit { replace(0, length, "design o") } }
        composeRule.onNodeWithText("Combine").assertExists()
        composeRule.onNodeWithText("Either side matches").assertExists()
        composeRule.onNodeWithText("OR").performClick()
        composeRule.runOnIdle { assertEquals("design OR ", search.text.toString()) }
    }

    @Test
    fun `an empty library offers to write a note`() {
        var wroteNote = false
        show(LibraryUiState(paged = PagedCards(isLoading = false)), LibraryActions(onWriteNote = { wroteNote = true }))

        composeRule.onNodeWithText("Let's add your first card!").assertExists()
        composeRule.onNodeWithText("Write a note").performClick()

        assertTrue(wroteNote)
    }

    @Test
    fun `a search that finds nothing offers the spelling the server suggests`() {
        var used: String? = null
        show(
            LibraryUiState(search = "kestral", paged = PagedCards(isLoading = false, didYouMean = "kestrel")),
            LibraryActions(onUseSuggestion = { used = it }),
        )

        composeRule.onNodeWithText("Did you mean “kestrel”?").performClick()

        assertEquals("kestrel", used)
    }

    /** An empty search above an 80 dp tab bar, and a way to put a keyboard this tall over the bottom of the window. */
    private fun showEmptySearch(actions: LibraryActions = LibraryActions()): (keyboard: Dp) -> Unit {
        lateinit var view: View
        composeRule.setContent {
            view = LocalView.current
            TeakTheme {
                Box(Modifier.fillMaxSize().padding(bottom = 80.dp)) {
                    LibraryScreen(
                        state = LibraryUiState(search = "kestral", paged = PagedCards(isLoading = false, didYouMean = "kestrel")),
                        searchState = TextFieldState("kestral"),
                        selectedCardId = null,
                        actions = actions,
                    )
                }
            }
        }
        return { keyboard ->
            composeRule.runOnIdle {
                val height = with(composeRule.density) { keyboard.roundToPx() }
                val insets = WindowInsetsCompat.Builder()
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, height))
                    .setVisible(WindowInsetsCompat.Type.ime(), height > 0)
                    .build()
                ViewCompat.dispatchApplyWindowInsets(view.rootView, insets)
            }
            composeRule.waitForIdle()
        }
    }

    private fun suggestion() = composeRule.onNodeWithText("Did you mean “kestrel”?")

    @Test
    @Config(qualifiers = "w411dp-h891dp-port")
    fun `the suggested spelling stays above the keyboard, and returns to the middle without it`() {
        var used: String? = null
        val setKeyboard = showEmptySearch(LibraryActions(onUseSuggestion = { used = it }))
        val window = composeRule.onRoot().getBoundsInRoot()
        val before = suggestion().getBoundsInRoot()

        setKeyboard(420.dp)
        val above = suggestion().getBoundsInRoot()
        assertTrue(above.bottom <= window.bottom - 420.dp, "The button ends at ${above.bottom}")
        assertTrue(above.top < before.top)
        suggestion().performClick()
        assertEquals("kestrel", used)

        setKeyboard(0.dp)
        assertEquals(before, suggestion().getBoundsInRoot())
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun `the suggested spelling can be scrolled to above the keyboard on its side`() {
        val setKeyboard = showEmptySearch()
        val window = composeRule.onRoot().getBoundsInRoot()

        setKeyboard(200.dp)
        suggestion().performScrollTo()

        assertTrue(suggestion().getBoundsInRoot().bottom <= window.bottom - 200.dp)
    }

    @Test
    fun `tapping a tile opens its card`() {
        var opened: String? = null
        val note = CardSummary(id = "n1", creationTime = 0.0, type = CardType.Text, title = "", previewText = "Buy milk")
        show(
            LibraryUiState(paged = PagedCards(cards = listOf(note), isLoading = false, isDone = true)),
            LibraryActions(onOpenCard = { opened = it }),
        )

        composeRule.onNodeWithContentDescription("Note, Buy milk").performClick()

        assertEquals("n1", opened)
    }

    @Test
    fun `long-pressing a tile offers archive and more like this`() {
        var similar: String? = null
        var archived: Pair<String, Boolean>? = null
        val link = CardSummary(id = "l1", creationTime = 0.0, type = CardType.Link, title = "Desk lamp", url = "https://example.com")
        show(
            LibraryUiState(paged = PagedCards(cards = listOf(link), isLoading = false, isDone = true)),
            LibraryActions(onMoreLikeThis = { similar = it }, onArchiveCard = { id, on -> archived = id to on }),
        )

        composeRule.onNodeWithContentDescription("Link, Desk lamp").performTouchInput { longClick() }
        composeRule.onNode(hasText("Archive") and hasAnyAncestor(isPopup())).performClick()
        assertEquals("l1" to true, archived)

        composeRule.onNodeWithContentDescription("Link, Desk lamp").performTouchInput { longClick() }
        composeRule.onNodeWithText("More like this").performClick()
        assertEquals("l1", similar)
    }

    @Test
    fun `a done product link reads its state and price`() {
        val link = CardSummary(
            id = "l1",
            creationTime = 0.0,
            type = CardType.Link,
            title = "Desk lamp",
            completedAt = 1.0,
            linkCategory = "product",
            linkPrice = LinkPrice(24.99, "USD"),
        )
        show(LibraryUiState(paged = PagedCards(cards = listOf(link), isLoading = false, isDone = true)), LibraryActions())
        composeRule.onNodeWithContentDescription("Link, Desk lamp, Marked as bought, \$24.99").assertExists()
    }

    @Test
    fun `TalkBack gets the tile menu as custom actions`() {
        var similar: String? = null
        val link = CardSummary(id = "l1", creationTime = 0.0, type = CardType.Link, title = "Desk lamp", url = "https://example.com")
        show(
            LibraryUiState(paged = PagedCards(cards = listOf(link), isLoading = false, isDone = true)),
            LibraryActions(onMoreLikeThis = { similar = it }),
        )
        val actions = composeRule.onNodeWithContentDescription("Link, Desk lamp").fetchSemanticsNode()
            .config[SemanticsActions.CustomActions]
        assertEquals(listOf("Select", "Pin to top", "Archive", "More like this"), actions.map { it.label })
        composeRule.runOnIdle { actions.last().action() }
        assertEquals("l1", similar)
    }

    @Test
    fun `a card's menu pins it, a pinned card's unpins it, and archived cards can't be pinned`() {
        var pinned: Pair<String, Boolean>? = null
        val link = CardSummary(id = "l1", creationTime = 0.0, type = CardType.Link, title = "Desk lamp", url = "https://example.com")
        show(
            LibraryUiState(paged = PagedCards(cards = listOf(link), isLoading = false, isDone = true)),
            LibraryActions(onPinCard = { id, on -> pinned = id to on }),
        )
        composeRule.onNodeWithContentDescription("Link, Desk lamp").performTouchInput { longClick() }
        composeRule.onNode(hasText("Pin to top") and hasAnyAncestor(isPopup())).performClick()
        assertEquals("l1" to true, pinned)

        val pinnedLink = tileMenu(link.copy(isPinned = true), inTrash = false, LibraryActions(onPinCard = { id, on -> pinned = id to on }))
        assertEquals(listOf("native.actions.select", "native.actions.unpin"), pinnedLink.take(2).map { (it.label as UiText.Message).key })
        pinnedLink[1].onClick()
        assertEquals("l1" to false, pinned)

        val archived = tileMenu(link.copy(isArchived = true), inTrash = false, LibraryActions())
        assertTrue(archived.none { (it.label as UiText.Message).key == "native.actions.pin" })
        val trashed = tileMenu(link, inTrash = true, LibraryActions())
        assertTrue(trashed.none { (it.label as UiText.Message).key == "native.actions.pin" })
    }

    @Test
    fun `the plain library shows its pinned cards in a row above the grid`() {
        val pin = CardSummary(id = "p1", creationTime = 0.0, type = CardType.Text, title = "", previewText = "Less, but better.", isPinned = true)
        val note = CardSummary(id = "n1", creationTime = 0.0, type = CardType.Text, title = "", previewText = "Buy milk")
        show(LibraryUiState(paged = PagedCards(cards = listOf(note, pin), isLoading = false, isDone = true), pinned = listOf(pin)), LibraryActions())

        composeRule.onNodeWithContentDescription("Pinned").assertExists()
        composeRule.onNodeWithContentDescription("Note, Less, but better.").assertExists()
        composeRule.onNodeWithContentDescription("Note, Buy milk").assertExists()
    }

    @Test
    fun `a sorted library has no pinned row`() {
        val pin = CardSummary(id = "p1", creationTime = 0.0, type = CardType.Text, title = "", previewText = "Less, but better.", isPinned = true)
        show(
            LibraryUiState(
                filters = LibraryFilters(sort = CardSort.Title),
                paged = PagedCards(cards = listOf(pin), isLoading = false, isDone = true),
                pinned = listOf(pin),
            ),
            LibraryActions(),
        )

        composeRule.onNodeWithContentDescription("Pinned").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("Note, Less, but better.").assertExists()
    }

    @Test
    fun `a card a highlight matched shows the passage and reads it out`() {
        val match = HighlightMatch(part = "quote", highlightId = "h1", text = "Your returns are driven by compounding.", matchStart = 27, matchEnd = 38)
        val link = CardSummary(
            id = "l1",
            creationTime = 0.0,
            type = CardType.Link,
            title = "The Psychology of Money",
            url = "https://collabfund.com",
            highlightMatch = match,
        )
        show(LibraryUiState(search = "compounding", paged = PagedCards(cards = listOf(link), isLoading = false, isDone = true)), LibraryActions())

        composeRule.onNodeWithContentDescription(
            "Link, The Psychology of Money, Matched highlight: Your returns are driven by compounding.",
        ).assertExists()
    }

    @Test
    fun `the sort menu lists the new orders and picks one`() {
        var sorted: CardSort? = null
        show(LibraryUiState(paged = PagedCards(isLoading = false)), LibraryActions(onSort = { sorted = it }))

        composeRule.onNodeWithContentDescription("Sort").performClick()
        listOf("Newest first", "Oldest first", "Title A–Z", "Site", "Recently updated", "Recently opened", "Shuffle").forEach {
            composeRule.onNode(hasText(it) and hasAnyAncestor(isPopup())).assertExists()
        }
        composeRule.onNode(hasText("Title A–Z") and hasAnyAncestor(isPopup())).performClick()
        assertEquals(CardSort.Title, sorted)
    }
}
