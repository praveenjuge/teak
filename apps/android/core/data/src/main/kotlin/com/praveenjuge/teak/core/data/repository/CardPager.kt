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
    val isLoading: Boolean = true,
    val showsOtherQuery: Boolean = false,
    val isLoadingMore: Boolean = false,
    val isRefreshing: Boolean = false,
    val isDone: Boolean = false,
    val error: Throwable? = null,
    val similarity: String? = null,
    val didYouMean: String? = null,
)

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

    /** Whether more was asked for while the first page was still without its cursor. */
    private var wantsMore = false

    private var previous: List<CardSummary> = emptyList()

    private var shownQuery: CardQuery? = null
    private val _state = MutableStateFlow(PagedCards())
    val state: StateFlow<PagedCards> = _state.asStateFlow()

    fun load(newQuery: CardQuery) {
        query = newQuery
        refreshing = false
        restartedForCursor = false
        restart(repository.known(newQuery, pageSize))
    }

    fun refresh() {
        refreshing = true
        restartedForCursor = false
        restart()
    }

    fun loadMore() {
        val last = slots.lastOrNull()?.page ?: return
        val next = last.continueCursor
        if (last.isDone) return
        if (next == null) {
            wantsMore = true
            return
        }
        subscribe(Slot(next))
    }

    fun retry() {
        val failed = slots.indexOfFirst { it.error != null }
        if (failed < 0) return
        if (failed == 0) return restart()
        val slot = slots[failed]
        slots.subList(failed, slots.size).apply { forEach { it.job?.cancel() } }.clear()
        subscribe(Slot(slot.cursor))
    }

    /** Reads the view from its top, showing [known] until the answer comes. */
    private fun restart(known: CardSummaryPage? = null) {
        wantsMore = false
        previous = _state.value.cards
        slots.forEach { it.job?.cancel() }
        slots.clear()
        subscribe(Slot(null, page = known))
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
                if (wantsMore && slot.page?.continueCursor != null) {
                    wantsMore = false
                    loadMore()
                }
            }
        }
    }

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
            didYouMean = first?.page?.didYouMean,
        )
    }

    companion object {
        const val PAGE_SIZE = 20

        private fun Throwable?.isInvalidCursor() = (this as? TeakException)?.let { it.status == 400 && it.code == "INVALID_INPUT" } == true
    }
}
