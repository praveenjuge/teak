package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardSummaryPage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class PagedCards(
    val cards: List<CardSummary> = emptyList(),
    /** The first page is on its way. [cards] then holds what the last load showed, if anything. */
    val isLoading: Boolean = true,
    /** [cards] are still another query's, kept on screen while this one loads: nothing should act on them. */
    val showsOtherQuery: Boolean = false,
    val isLoadingMore: Boolean = false,
    val isRefreshing: Boolean = false,
    val isDone: Boolean = false,
    val error: Throwable? = null,
    /** The first page's `similarity`, for a `like:` search. */
    val similarity: String? = null,
)

/**
 * Infinite scroll over `GET /v1/cards`. Each page is its own live view, from the cursor the page before it ended
 * with. When a page reads again and ends somewhere else (a card was added or removed), the page after it starts over
 * from the new end, so pages never overlap or leave a gap between them.
 */
class CardPager(
    private val repository: CardsRepository,
    private val scope: CoroutineScope,
    private val pageSize: Int = PAGE_SIZE,
) {
    private class Slot(
        val cursor: String?,
        var job: Job? = null,
        var page: CardSummaryPage? = null,
        var error: Throwable? = null,
    )

    private val slots = mutableListOf<Slot>()
    private var query = CardQuery()
    private var refreshing = false
    private var restartedForCursor = false

    /** What showed before a new load or a refresh, kept until its first page comes, so the grid doesn't blink. */
    private var previous: List<CardSummary> = emptyList()

    /** The query the cards on screen came from. A refresh keeps it; a new query, or a refresh before it loads, doesn't. */
    private var shownQuery: CardQuery? = null
    private val _state = MutableStateFlow(PagedCards())
    val state: StateFlow<PagedCards> = _state.asStateFlow()

    fun load(newQuery: CardQuery) {
        query = newQuery
        // A new query is a new view, not a refresh of the one on screen.
        refreshing = false
        restartedForCursor = false
        restart()
    }

    fun refresh() {
        refreshing = true
        restartedForCursor = false
        restart()
    }

    fun loadMore() {
        val last = slots.lastOrNull()?.page ?: return
        val next = last.continueCursor
        if (last.isDone || next == null) return
        subscribe(Slot(next))
    }

    /** Tries the page that failed again, keeping the pages before it; a failed first page starts over. */
    fun retry() {
        val failed = slots.indexOfFirst { it.error != null }
        if (failed < 0) return
        if (failed == 0) return restart()
        val slot = slots[failed]
        slots.subList(failed, slots.size).apply { forEach { it.job?.cancel() } }.clear()
        subscribe(Slot(slot.cursor))
    }

    private fun restart() {
        previous = _state.value.cards
        slots.forEach { it.job?.cancel() }
        slots.clear()
        subscribe(Slot(null))
    }

    private fun subscribe(slot: Slot) {
        slots += slot
        publish()
        start(slot)
    }

    private fun start(slot: Slot) {
        slot.job = scope.launch {
            repository.page(query, slot.cursor, pageSize).collect { result ->
                val error = result.exceptionOrNull()
                if (slot.cursor != null && error.isInvalidCursor() && !restartedForCursor) {
                    // The cursor no longer reads (a backend deploy): start over, once per load, so a cursor that
                    // keeps failing shows its error instead.
                    restartedForCursor = true
                    restart()
                    return@collect
                }
                result.onSuccess {
                    slot.page = it
                    slot.error = null
                    followOn(slot, it)
                }.onFailure { slot.error = it }
                if (slot === slots.firstOrNull()) refreshing = false
                publish()
            }
        }
    }

    /**
     * The page after [slot] reads from where [slot] now ends, keeping what it shows until then; when it reads, the
     * page after it follows the same way. A page that is now the last drops the ones after it.
     */
    private fun followOn(slot: Slot, page: CardSummaryPage) {
        val index = slots.indexOf(slot)
        val after = slots.getOrNull(index + 1) ?: return
        val next = page.continueCursor
        if (next == after.cursor) return
        if (page.isDone || next == null) {
            slots.subList(index + 1, slots.size).apply { forEach { it.job?.cancel() } }.clear()
            return
        }
        after.job?.cancel()
        val moved = Slot(next, page = after.page)
        slots[index + 1] = moved
        start(moved)
    }

    private fun publish() {
        val seen = HashSet<String>()
        val first = slots.firstOrNull()
        val last = slots.lastOrNull()
        val loadingFirst = first != null && first.page == null && first.error == null
        if (!loadingFirst) previous = emptyList()
        val cards = if (loadingFirst) previous else slots.flatMap { it.page?.page.orEmpty() }.filter { seen.add(it.id) }
        if (!loadingFirst) shownQuery = query
        _state.value = PagedCards(
            cards = cards,
            isLoading = loadingFirst,
            showsOtherQuery = loadingFirst && cards.isNotEmpty() && shownQuery != query,
            isLoadingMore = slots.size > 1 && last?.page == null && last?.error == null,
            isRefreshing = refreshing,
            isDone = last?.page?.isDone == true,
            error = slots.firstNotNullOfOrNull { it.error },
            similarity = first?.page?.similarity,
        )
    }

    companion object {
        const val PAGE_SIZE = 20

        /** `/v1` refuses a cursor it can't read with `400 INVALID_INPUT`. */
        private fun Throwable?.isInvalidCursor() = (this as? TeakException)?.let { it.status == 400 && it.code == "INVALID_INPUT" } == true
    }
}
