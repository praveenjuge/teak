package com.praveenjuge.teak.feature.card

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.onAllNodesWithText
import com.praveenjuge.teak.core.model.MarkdownListItem
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardType
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTouchInput
import com.praveenjuge.teak.core.model.CardColor
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import com.praveenjuge.teak.core.model.FileMetadata

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class CardDetailUiTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun `markdown shows headings, list items and inline styles without their markers`() {
        compose.setContent {
            MarkdownText("# Trip plan\n\n- Pack **bags**\n  - Passport\n1. Book the `train`\n\n> Go early")
        }

        compose.onNode(isHeading() and hasText("Trip plan")).assertIsDisplayed()
        compose.onNodeWithText("Pack bags").assertIsDisplayed()
        compose.onNodeWithText("Passport").assertIsDisplayed()
        compose.onNodeWithText("Book the train").assertIsDisplayed()
        compose.onNodeWithText("Go early").assertIsDisplayed()
    }

    @Test
    fun `inline styles spanning words keep their style beside a card link`() {
        compose.setContent {
            CompositionLocalProvider(LocalCardLinks provides CardLinkContext(emptyMap()) {}) {
                MarkdownText("See **very important** and [read this](https://example.com) [[Spec|teak:k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b]]")
            }
        }

        compose.onNodeWithText("Spec").assertIsDisplayed()
        compose.onNodeWithText("very", substring = true).assertIsDisplayed()
        compose.onNodeWithText("read", substring = true).assertIsDisplayed()
        compose.onAllNodesWithText("**", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("](", substring = true).assertCountEquals(0)
    }

    @Test
    fun `a note shows its table and ticks a task from its checkbox`() {
        val ticked = mutableListOf<MarkdownListItem>()
        compose.setContent {
            MarkdownText("| Plan | Price |\n| --- | --- |\n| Free | $0 |\n\n- [ ] Milk\n- [x] Bread", onToggleTask = { ticked += it })
        }

        compose.onNodeWithText("Plan").assertIsDisplayed()
        compose.onNodeWithText("$0").assertIsDisplayed()
        compose.onAllNodesWithText("|", substring = true).assertCountEquals(0)
        compose.onNode(hasText("Bread") and isToggleable()).assertIsOn()
        compose.onNode(hasText("Milk") and isToggleable()).assertIsOff().performClick()

        assertEquals(listOf(MarkdownListItem(0, "•", "Milk", checked = false, line = 4)), ticked)
    }

    @Test
    fun `tapping a tag searches for it`() {
        val searched = mutableListOf<String>()
        val card = Card(id = "c1", creationTime = 0.0, type = CardType.Text, content = "Hello", tags = listOf("design"))
        compose.setContent {
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(onBack = {}, onEdit = {}, onSearchTag = { searched += it }),
            )
        }

        compose.onNodeWithText("design").performScrollTo().performClick()

        assertEquals(listOf("design"), searched)
    }


    @Test
    fun `View document opens a PDF in the app's reader`() {
        var opened = 0
        val card = Card(
            id = "c1",
            creationTime = 0.0,
            type = CardType.Document,
            fileUrl = "https://files.test/deck.pdf",
            fileMetadata = FileMetadata(fileName = "deck.pdf", mimeType = "application/pdf"),
        )
        compose.setContent {
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(onBack = {}, onEdit = {}, onSearchTag = {}, onViewPdf = { opened += 1 }),
            )
        }

        compose.onNodeWithText("View document").performScrollTo().performClick()

        assertEquals(1, opened)
    }

    @Test
    fun `Teak's suggested tags offer Keep and Remove`() {
        val kept = mutableListOf<String>()
        val removed = mutableListOf<String>()
        val card = Card(id = "c1", creationTime = 0.0, type = CardType.Text, content = "Hello", tags = listOf("design"), aiTags = listOf("Design", "macro"))
        compose.setContent {
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(
                    onBack = {},
                    onEdit = {},
                    onSearchTag = {},
                    onKeepTag = { kept += it },
                    onRemoveSuggestedTag = { removed += it },
                ),
            )
        }

        // One Tags row: the card's own tag, then Teak's suggestions, with no "Suggested by Teak" label.
        compose.onNodeWithText("design").performScrollTo().assertExists()
        compose.onNodeWithText("Suggested by Teak").assertDoesNotExist()
        // Semantics actions: the floating toolbar can sit over the last section in a short test window.
        compose.onNodeWithText("macro").performScrollTo().performSemanticsAction(SemanticsActions.OnClick)
        compose.onNodeWithContentDescription("Remove macro").performSemanticsAction(SemanticsActions.OnClick)

        assertEquals(listOf("macro"), kept)
        assertEquals(listOf("macro"), removed)
    }

    @Test
    fun `a link's title is edited in the top bar`() {
        val saved = mutableListOf<String>()
        val card = Card(id = "l1", creationTime = 0.0, type = CardType.Link, url = "https://example.com", metadataTitle = "Example")
        compose.setContent {
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(onBack = {}, onEdit = {}, onSearchTag = {}, onSaveTitle = { saved += it }),
            )
        }

        val field = compose.onNodeWithContentDescription("Title")
        field.performTextReplacement("Field notes")
        field.performImeAction()

        assertEquals(listOf("Field notes"), saved)
    }

    @Test
    fun `a saved title arriving late keeps newer typing`() {
        val saved = mutableListOf<String>()
        var title by mutableStateOf("Example")
        compose.setContent {
            val card = Card(id = "l1", creationTime = 0.0, type = CardType.Link, url = "https://example.com", metadataTitle = title)
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(onBack = {}, onEdit = {}, onSearchTag = {}, onSaveTitle = { saved += it }),
            )
        }

        val field = compose.onNodeWithContentDescription("Title")
        field.performTextReplacement("Field notes")
        field.performImeAction()
        // Typing again before the card reports the first save.
        field.performTextReplacement("Field notes 2")
        title = "Field notes"
        compose.waitForIdle()

        field.assertTextEquals("Field notes 2")
        field.performImeAction()
        assertEquals(listOf("Field notes", "Field notes 2"), saved)
    }

    @Test
    fun `leaving the card while typing a title saves it`() {
        val saved = mutableListOf<String>()
        var open by mutableStateOf(true)
        compose.setContent {
            if (open) {
                val card = Card(id = "l1", creationTime = 0.0, type = CardType.Link, url = "https://example.com", metadataTitle = "Example")
                CardDetailScreen(
                    state = CardDetailUiState(isLoading = false, card = card),
                    snackbarHostState = SnackbarHostState(),
                    callbacks = CardDetailCallbacks(onBack = {}, onEdit = {}, onSearchTag = {}, onSaveTitle = { saved += it }),
                )
            }
        }

        compose.onNodeWithContentDescription("Title").performTextReplacement("Field notes")
        open = false
        compose.waitForIdle()

        assertEquals(listOf("Field notes"), saved)
    }

    private fun paletteScreen(card: Card, added: MutableList<String>, removed: MutableList<String>) {
        compose.setContent {
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(
                    onBack = {},
                    onEdit = {},
                    onSearchTag = {},
                    onAddColor = { added += it },
                    onRemoveColor = { removed += it },
                ),
            )
        }
    }

    private val palette = Card(
        id = "p1",
        creationTime = 0.0,
        type = CardType.Palette,
        colors = listOf(CardColor("#FF5500"), CardColor("#4ECDC4")),
    )

    @Test
    fun `Add color checks the hex code before adding it`() {
        val added = mutableListOf<String>()
        paletteScreen(palette, added, mutableListOf())

        compose.onNodeWithContentDescription("Add color").performClick()
        val field = compose.onNode(hasSetTextAction())
        field.performTextReplacement("nope")
        compose.onNodeWithText("Enter a hex code, such as #FF5500").assertIsDisplayed()
        compose.onNodeWithText("Add").assertIsNotEnabled()

        field.performTextReplacement("#4ecdc4")
        compose.onNodeWithText("#4ECDC4 is already in this palette").assertIsDisplayed()
        compose.onNodeWithText("Add").assertIsNotEnabled()

        field.performTextReplacement("2a9d8f")
        compose.onNodeWithText("Add").assertIsEnabled().performClick()
        compose.waitForIdle()

        assertEquals(listOf("#2A9D8F"), added)
    }

    @Test
    fun `long-pressing a swatch offers Remove color while another color stays`() {
        val removed = mutableListOf<String>()
        paletteScreen(palette, mutableListOf(), removed)

        compose.onNodeWithText("#FF5500").performTouchInput { longClick() }
        compose.onNodeWithText("Remove color").performClick()

        assertEquals(listOf("#FF5500"), removed)
    }

    @Test
    fun `a full palette has no add tile, a one-color palette no Remove, and Trash neither`() {
        var card by mutableStateOf(palette.copy(colors = List(12) { CardColor("#%06X".format(it * 0x111111)) }))
        compose.setContent {
            CardDetailScreen(
                state = CardDetailUiState(isLoading = false, card = card),
                snackbarHostState = SnackbarHostState(),
                callbacks = CardDetailCallbacks(onBack = {}, onEdit = {}, onSearchTag = {}),
            )
        }
        compose.onNodeWithContentDescription("Add color").assertDoesNotExist()

        card = palette.copy(colors = listOf(CardColor("#FF5500")))
        compose.onNodeWithContentDescription("Add color").assertIsDisplayed()
        compose.onNodeWithText("#FF5500").performTouchInput { longClick() }
        compose.onNodeWithText("Remove color").assertDoesNotExist()

        card = palette.copy(isDeleted = true)
        compose.onNodeWithContentDescription("Add color").assertDoesNotExist()
        compose.onNodeWithText("#FF5500").performTouchInput { longClick() }
        compose.onNodeWithText("Remove color").assertDoesNotExist()
    }
}
