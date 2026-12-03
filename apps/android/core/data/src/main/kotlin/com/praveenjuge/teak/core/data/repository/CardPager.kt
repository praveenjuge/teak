package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.convex.AppApi
import com.praveenjuge.teak.core.data.convex.TeakException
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
)

/**
 * Infinite scroll over `searchMobileCardSummariesPaginated`, like Convex's `usePaginatedQuery`. Each page is its own
 * live view keyed by its cursors. Once the next page starts, a page reads up to that page's start (`endCursor`), so a
 * card added or removed grows or shrinks the page instead of moving where the next one begins: pages never overlap or
 * leave a gap between them.
 */
class CardPager(
    private val repository: CardsRepository,
    private val scope: CoroutineScope,
    private val pageSize: Int = PAGE_SIZE,
) {
    private class Slot(
        val cursor: String?,
        val endCursor: String? = null,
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
        val lastSlot = slots.lastOrNull() ?: return
        val last = lastSlot.page ?: return
        val next = last.continueCursor
        if (last.isDone || next == null) return
        if (lastSlot.endCursor == null) {
            // Keep what it shows while the pinned read comes, so nothing blinks.
            val pinned = Slot(lastSlot.cursor, endCursor = next, page = last)
            lastSlot.job?.cancel()
            slots[slots.lastIndex] = pinned
            start(pinned)
        }
        subscribe(Slot(next))
    }

    /** Tries the page that failed again, keeping the pages before it; a failed first page starts over. */
    fun retry() {
        val failed = slots.indexOfFirst { it.error != null }
        if (failed < 0) return
        if (failed == 0) return restart()
        val slot = slots[failed]
        slots.subList(failed, slots.size).apply { forEach { it.job?.cancel() } }.clear()
        subscribe(Slot(slot.cursor, slot.endCursor))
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
            repository.page(query, slot.cursor, pageSize, slot.endCursor).collect { result ->
                val error = result.exceptionOrNull()
                if ((slot.cursor != null || slot.endCursor != null) && error.isInvalidCursor() && !restartedForCursor) {
                    // The paginated query changed underneath us (a backend deploy): start over,
                    // once per load, so a cursor that keeps failing shows its error instead.
                    restartedForCursor = true
                    restart()
                    return@collect
                }
                result.onSuccess {
                    slot.page = it
                    slot.error = null
                }.onFailure { slot.error = it }
                if (slot === slots.firstOrNull()) refreshing = false
                publish()
            }
        }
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
        )
    }

    companion object {
        const val PAGE_SIZE = 20

        private fun Throwable?.isInvalidCursor() = (this as? TeakException)?.code == AppApi.INVALID_CURSOR
    }
}
