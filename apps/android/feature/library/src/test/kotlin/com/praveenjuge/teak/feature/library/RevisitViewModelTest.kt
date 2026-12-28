package com.praveenjuge.teak.feature.library

import androidx.compose.ui.input.key.Key
import com.praveenjuge.teak.core.data.repository.CardQuery
import com.praveenjuge.teak.core.data.repository.CardsRepository
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.UiText
import com.praveenjuge.teak.core.testing.FakeCardsRepository
import com.praveenjuge.teak.core.testing.MainDispatcherRule
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RevisitViewModelTest {
    @get:Rule val mainDispatcherRule = MainDispatcherRule()

    private val repository = FakeCardsRepository()

    private fun deck(vararg ids: String): RevisitViewModel {
        repository.summaries.value = ids.map { CardSummary(id = it, creationTime = 0.0, type = CardType.Text, title = it) }
        return RevisitViewModel(repository).apply { start(CardQuery(search = "design")) }
    }

    @Test
    fun `deals the day's deck of the current view in one read`() = runTest {
        val viewModel = deck("a", "b")
        advanceUntilIdle()

        assertEquals(listOf(FakeCardsRepository.RevisitDeal(CardQuery(search = "design"), emptyList(), false)), repository.revisitDeals)
        assertEquals(emptyList(), repository.queries)
        assertEquals(UiText.of("native.revisit.position", 1, 2), viewModel.state.value.progress)
    }

    @Test
    fun `archive takes a card out, keep moves on, and the end counts both`() = runTest {
        val viewModel = deck("a", "b")
        advanceUntilIdle()
        viewModel.archive()
        advanceUntilIdle()
        viewModel.keep()

        val state = viewModel.state.value
        assertTrue(state.isFinished)
        assertEquals(UiText.of("native.revisit.summary", 1, 1), state.summary)
        assertEquals(listOf("archive:a"), repository.writes)
    }

    @Test
    fun `undo brings the last archived card back`() = runTest {
        val viewModel = deck("a", "b")
        advanceUntilIdle()
        viewModel.archive()
        advanceUntilIdle()
        viewModel.undo()
        advanceUntilIdle()

        assertEquals("a", viewModel.state.value.current?.id)
        assertEquals(listOf("archive:a", "unarchive:a"), repository.writes)
        assertNull(viewModel.state.value.archivedNote)
    }

    @Test
    fun `keep waits for an archive that is still saving`() = runTest {
        val saved = CompletableDeferred<Unit>()
        val slowArchive = object : CardsRepository by repository {
            override suspend fun setArchived(id: String, archived: Boolean) {
                saved.await()
                repository.setArchived(id, archived)
            }
        }
        repository.summaries.value = listOf("a", "b", "c").map { CardSummary(id = it, creationTime = 0.0, type = CardType.Text, title = it) }
        val viewModel = RevisitViewModel(slowArchive).apply { start(CardQuery(search = "design")) }
        advanceUntilIdle()
        val first = viewModel.state.value.current?.id
        viewModel.archive()
        viewModel.keep()
        assertEquals(first, viewModel.state.value.current?.id)
        saved.complete(Unit)
        advanceUntilIdle()
        assertEquals(1, viewModel.state.value.position)
        assertEquals(UiText.of("native.revisit.summary", 1, 0), viewModel.state.value.summary)

        viewModel.keep()
        assertNull(viewModel.state.value.archivedNote)
        assertEquals(2, viewModel.state.value.position)
    }

    @Test
    fun `a failed archive or undo says so and leaves the deck where it was`() = runTest {
        val viewModel = deck("a", "b")
        advanceUntilIdle()
        viewModel.archive()
        advanceUntilIdle()
        repository.failingIds = setOf("a")
        viewModel.undo()
        advanceUntilIdle()

        assertEquals("b", viewModel.state.value.current?.id)
        assertEquals(UiText.of("native.revisit.updateFailed"), viewModel.state.value.error)
        viewModel.errorShown()

        repository.failingIds = setOf("b")
        viewModel.archive()
        advanceUntilIdle()
        assertEquals("b", viewModel.state.value.current?.id)
        assertEquals(UiText.of("native.revisit.updateFailed"), viewModel.state.value.error)
    }

    @Test
    fun `a keep and its undo are both remembered`() = runTest {
        val viewModel = deck("a", "b")
        advanceUntilIdle()
        viewModel.keep()
        viewModel.undo()
        viewModel.keep()
        advanceUntilIdle()

        assertEquals(listOf("a" to true, "a" to false, "a" to true), repository.revisited)
        assertEquals("b", viewModel.state.value.current?.id)
    }

    @Test
    fun `a finished deck asks for the next one, then for the view from its start`() = runTest {
        repository.revisitHasMore = true
        val viewModel = deck("a")
        advanceUntilIdle()
        viewModel.keep()
        repository.revisitHasMore = false
        viewModel.deal()
        advanceUntilIdle()
        assertEquals(listOf("a"), repository.revisitDeals.last().seen)
        assertFalse(repository.revisitDeals.last().startOver)

        viewModel.keep()
        viewModel.deal()
        advanceUntilIdle()
        assertEquals(emptyList(), repository.revisitDeals.last().seen)
        assertTrue(repository.revisitDeals.last().startOver)
    }

    @Test
    fun `retrying a failed deal asks for the same deck`() = runTest {
        val viewModel = deck("a")
        advanceUntilIdle()
        viewModel.keep()
        repository.revisitError = IllegalStateException("offline")
        viewModel.deal()
        advanceUntilIdle()
        assertTrue(viewModel.state.value.failed)

        repository.revisitError = null
        viewModel.deal()
        advanceUntilIdle()
        assertTrue(repository.revisitDeals.last().startOver)
        assertEquals("a", viewModel.state.value.current?.id)
    }

    @Test
    fun `an empty view has nothing to revisit`() = runTest {
        val viewModel = deck()
        advanceUntilIdle()
        assertTrue(viewModel.state.value.isEmpty)
    }

    @Test
    fun `keys match the web deck`() {
        assertEquals(RevisitKey.Archive, revisitKeyAction(Key.DirectionLeft))
        assertEquals(RevisitKey.Archive, revisitKeyAction(Key.A))
        assertEquals(RevisitKey.Keep, revisitKeyAction(Key.DirectionRight))
        assertEquals(RevisitKey.Keep, revisitKeyAction(Key.K))
        assertEquals(RevisitKey.Undo, revisitKeyAction(Key.Z))
        assertEquals(RevisitKey.Open, revisitKeyAction(Key.Spacebar))
        assertNull(revisitKeyAction(Key.Q))
    }
}
