package com.praveenjuge.teak.core.testing

import com.praveenjuge.teak.core.data.repository.CardQuery
import com.praveenjuge.teak.core.data.repository.CardsRepository
import com.praveenjuge.teak.core.data.repository.LibraryView
import com.praveenjuge.teak.core.model.BulkAction
import com.praveenjuge.teak.core.model.BulkResult
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardBacklinks
import com.praveenjuge.teak.core.model.CardFieldChange
import com.praveenjuge.teak.core.model.PendingEdits
import com.praveenjuge.teak.core.model.CardLinkTarget
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardSummaryPage
import com.praveenjuge.teak.core.model.LinkedCard
import com.praveenjuge.teak.core.model.RefreshOutcome
import com.praveenjuge.teak.core.model.SearchIsValue
import com.praveenjuge.teak.core.model.SearchQualifier
import com.praveenjuge.teak.core.model.SearchQuery
import com.praveenjuge.teak.core.model.SimilarAnchor
import com.praveenjuge.teak.core.model.TrashCount
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import java.io.File

class FakeCardsRepository : CardsRepository {
    val summaries = MutableStateFlow<List<CardSummary>>(emptyList())
    val cards = MutableStateFlow<Map<String, Card>>(emptyMap())
    val queries = mutableListOf<CardQuery>()
    val writes = mutableListOf<String>()
    val created = mutableListOf<String>()
    val linkTargetRequests = mutableListOf<List<String>>()
    var failingIds: Set<String> = emptySet()
    var createError: Exception? = null
    var emptyTrashError: Exception? = null
    var refreshOutcome: RefreshOutcome = RefreshOutcome.Queued
    var linkTargets: List<CardLinkTarget> = emptyList()
    var backlinks = CardBacklinks()
    var linkableCards: List<LinkedCard> = emptyList()
    val linkSuggestionQueries = mutableListOf<String>()
    var linkSuggestionError: Exception? = null
    var hiddenCards = false
    var similarity: String? = null

    override fun page(query: CardQuery, cursor: String?, numItems: Int): Flow<Result<CardSummaryPage>> {
        queries += query
        val pinnedOnly = SearchQualifier.Is(SearchIsValue.Pinned) in SearchQuery.parse(query.search).qualifiers
        return summaries.map { cards ->
            val all = if (pinnedOnly) cards.filter(CardSummary::pinned) else cards
            val start = cursor?.toInt() ?: 0
            val end = minOf(all.size, start + numItems)
            Result.success(
                CardSummaryPage(
                    page = all.subList(minOf(start, end), end),
                    isDone = end >= all.size,
                    continueCursor = end.toString(),
                    similarity = similarity,
                ),
            )
        }
    }

    var known: Map<CardQuery, CardSummaryPage> = emptyMap()

    override fun known(query: CardQuery, numItems: Int): CardSummaryPage? = known[query]

    override fun card(id: String): Flow<Result<Card?>> = cards.map { Result.success(it[id]) }

    override suspend fun setFavorite(id: String, favorite: Boolean) = write("favorite:$id:$favorite", id) {
        it.copy(isFavorited = favorite)
    }

    override suspend fun setArchived(id: String, archived: Boolean) {
        write("${if (archived) "archive" else "unarchive"}:$id", id) { it.copy(isArchived = archived.takeIf { a -> a }) }
        summaries.value = summaries.value.map { if (it.id == id) it.copy(isArchived = archived.takeIf { a -> a }) else it }
    }

    override suspend fun setDone(id: String, done: Boolean) = write("${if (done) "done" else "undone"}:$id", id) {
        it.copy(completedAt = if (done) 1.0 else null)
    }

    var pinError: Exception? = null

    override suspend fun setPinned(id: String, pinned: Boolean) {
        pinError?.let { throw it }
        write("${if (pinned) "pin" else "unpin"}:$id", id) { it }
        summaries.value = summaries.value.map { if (it.id == id) it.copy(isPinned = pinned.takeIf { p -> p }) else it }
    }

    val opened = mutableListOf<String>()

    override suspend fun recordOpened(id: String) {
        opened += id
    }

    data class RevisitDeal(val query: CardQuery, val seen: List<String>, val startOver: Boolean)

    val revisitDeals = mutableListOf<RevisitDeal>()
    val revisited = mutableListOf<Pair<String, Boolean>>()
    var revisitHasMore = false
    var revisitError: Exception? = null

    override suspend fun revisitDeck(query: CardQuery, seen: List<String>, startOver: Boolean): CardSummaryPage {
        revisitDeals += RevisitDeal(query, seen, startOver)
        revisitError?.let { throw it }
        return CardSummaryPage(summaries.value.filterNot { it.archived }, isDone = !revisitHasMore)
    }

    override suspend fun recordRevisited(id: String, kept: Boolean) {
        revisited += id to kept
    }

    override suspend fun moveToTrash(id: String) = write("trash:$id", id) { it.copy(isDeleted = true) }

    override suspend fun restore(id: String) = write("restore:$id", id) { it.copy(isDeleted = null) }

    override suspend fun deleteForever(id: String) {
        write("deleteForever:$id", id) { it }
        cards.value = cards.value - id
        summaries.value = summaries.value.filterNot { it.id == id }
    }

    var hiddenTrashCount = 0

    override fun trashCount(): Flow<Result<TrashCount>> =
        summaries.map { Result.success(TrashCount((it.size + hiddenTrashCount).toDouble())) }

    override suspend fun emptyTrash(): TrashCount {
        emptyTrashError?.let { throw it }
        val count = summaries.value.size + hiddenTrashCount
        writes += "emptyTrash"
        hiddenTrashCount = 0
        summaries.value = emptyList()
        return TrashCount(count.toDouble())
    }

    override suspend fun bulk(action: BulkAction, ids: List<String>, tags: List<String>, folderId: String?): BulkResult {
        val failed = ids.filter { it in failingIds }
        val updated = ids - failed.toSet()
        val detail = when (action) {
            BulkAction.AddTags, BulkAction.RemoveTags -> ":${tags.joinToString(",")}"
            BulkAction.AddToFolder -> ":$folderId"
            else -> ""
        }
        writes += "bulk:${action.wireName}:${updated.joinToString(",")}$detail"
        return BulkResult(updated, failed)
    }

    override suspend fun refresh(id: String): RefreshOutcome {
        if (id in failingIds) throw IllegalStateException("Refresh failed for $id")
        writes += "refresh:$id"
        return refreshOutcome
    }

    override suspend fun apply(id: String, changes: List<CardFieldChange>) {
        for (change in changes) {
            write("edit:$id:$change", id) { card -> PendingEdits.apply(card, listOf(change), now = 1.0) }
        }
    }

    var queuesCreates = false

    val createdSources = mutableListOf<String>()

    override suspend fun createFromText(text: String, source: String): String? {
        createError?.let { throw it }
        created += text
        createdSources += source
        return if (queuesCreates) null else "new-${created.size}"
    }

    val kept = MutableStateFlow<Set<String>>(emptySet())
    var keepError: Exception? = null
    override val keptOffline: Flow<Set<String>> = kept

    override suspend fun keepOffline(card: Card) {
        keepError?.let { throw it }
        writes += "keep:${card.id}"
        kept.value += card.id
    }

    override suspend fun removeOfflineCopy(id: String) {
        writes += "unkeep:$id"
        kept.value -= id
    }

    override fun offlineFile(id: String): File? = null

    override val offlineChanges: Flow<Long> = MutableStateFlow(0L)

    override fun linkTargets(ids: List<String>): Flow<Result<List<CardLinkTarget>>> {
        linkTargetRequests += ids
        return flowOf(Result.success(linkTargets.filter { it.id in ids }))
    }

    override fun backlinks(id: String): Flow<Result<CardBacklinks>> = flowOf(Result.success(backlinks))

    override fun linkSuggestions(query: String, excludeCardId: String): Flow<Result<List<LinkedCard>>> {
        linkSuggestionQueries += query
        val error = linkSuggestionError
        if (error != null) return flowOf(Result.failure(error))
        return flowOf(Result.success(linkableCards.filter { it.id != excludeCardId && it.title.contains(query, ignoreCase = true) }))
    }

    override fun similarAnchor(id: String): Flow<Result<SimilarAnchor>> =
        cards.map { Result.success(it[id]?.let { card -> SimilarAnchor("ok", card.content) } ?: SimilarAnchor("unavailable")) }

    override fun viewHasHiddenCards(view: LibraryView, folderId: String?): Flow<Result<Boolean>> = flowOf(Result.success(hiddenCards))

    private fun write(label: String, id: String, transform: (Card) -> Card) {
        if (id in failingIds) throw IllegalStateException("Write failed for $id")
        writes += label
        cards.value[id]?.let { cards.value = cards.value + (id to transform(it)) }
    }
}
