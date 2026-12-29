package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.api.ANDROID_CLIENT
import com.praveenjuge.teak.core.data.api.SHARE_INTENT_CLIENT
import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.isOffline
import com.praveenjuge.teak.core.data.api.notFoundAsNull
import com.praveenjuge.teak.core.data.api.send
import com.praveenjuge.teak.core.data.api.subscribe
import com.praveenjuge.teak.core.data.reportCardLimit
import com.praveenjuge.teak.core.data.offline.OfflineCopies
import com.praveenjuge.teak.core.data.offline.Outbox
import com.praveenjuge.teak.core.data.offline.OutboxItem
import com.praveenjuge.teak.core.model.BulkAction
import com.praveenjuge.teak.core.model.BulkResult
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardBacklinks
import com.praveenjuge.teak.core.model.CardFieldChange
import com.praveenjuge.teak.core.model.CardLinkTarget
import com.praveenjuge.teak.core.model.CardSummaryPage
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.CreatedAtRange
import com.praveenjuge.teak.core.model.LibraryFilters
import com.praveenjuge.teak.core.model.LinkDetection
import com.praveenjuge.teak.core.model.LinkedCard
import com.praveenjuge.teak.core.model.MAX_BULK_CARD_IDS
import com.praveenjuge.teak.core.model.PendingEdits
import com.praveenjuge.teak.core.model.RefreshOutcome
import com.praveenjuge.teak.core.model.SimilarAnchor
import com.praveenjuge.teak.core.model.TrashCount
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.filterNot
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.io.IOException
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton

internal const val CARD_SOURCE = "android"

const val SHARE_INTENT_SOURCE = "share_intent"

private const val SERVER_CHECK_TIMEOUT_MS = 5_000L

data class CardQuery(
    val search: String = "",
    val range: CreatedAtRange? = null,
    val filters: LibraryFilters = LibraryFilters.Empty,
    val folderId: String? = null,
)

/** Every card, newest first: what Home opens with. */
private val WHOLE_LIBRARY = CardQuery()

enum class LibraryView(val wireName: String) { All("all"), Favorites("favorites"), Archive("archive"), Trash("trash") }

interface CardsRepository {
    fun page(query: CardQuery, cursor: String?, numItems: Int): Flow<Result<CardSummaryPage>>

    /**
     * What a view can open with while [page] reads it: its first page from earlier, or for some types or
     * Favorites, the matching cards among the library's newest. Those come without a cursor.
     */
    fun known(query: CardQuery, numItems: Int): CardSummaryPage?

    fun card(id: String): Flow<Result<Card?>>

    suspend fun setFavorite(id: String, favorite: Boolean)
    suspend fun setArchived(id: String, archived: Boolean)
    suspend fun setDone(id: String, done: Boolean)

    suspend fun setPinned(id: String, pinned: Boolean)

    suspend fun recordOpened(id: String)

    /**
     * What is left of today's Revisit deck, or the next one once none is. Teak picks the cards, so every device
     * shows the same ones. `seen` are the cards shown here already; `startOver` deals the whole view again.
     */
    suspend fun revisitDeck(query: CardQuery, seen: List<String>, startOver: Boolean): CardSummaryPage

    /** Remembers that a card was kept in Revisit, or with `kept` false takes that back. */
    suspend fun recordRevisited(id: String, kept: Boolean)
    suspend fun moveToTrash(id: String)
    suspend fun restore(id: String)
    suspend fun deleteForever(id: String)

    suspend fun emptyTrash(): TrashCount

    fun trashCount(): Flow<Result<TrashCount>>

    suspend fun bulk(action: BulkAction, ids: List<String>, tags: List<String> = emptyList(), folderId: String? = null): BulkResult

    suspend fun refresh(id: String): RefreshOutcome

    suspend fun apply(id: String, changes: List<CardFieldChange>)

    suspend fun createFromText(text: String, source: String = CARD_SOURCE): String?

    val keptOffline: Flow<Set<String>>

    suspend fun keepOffline(card: Card)

    suspend fun removeOfflineCopy(id: String)

    fun offlineFile(id: String): File?

    val offlineChanges: Flow<Long>

    fun linkTargets(ids: List<String>): Flow<Result<List<CardLinkTarget>>>
    fun backlinks(id: String): Flow<Result<CardBacklinks>>

    fun linkSuggestions(query: String, excludeCardId: String): Flow<Result<List<LinkedCard>>>
    fun similarAnchor(id: String): Flow<Result<SimilarAnchor>>
    fun viewHasHiddenCards(view: LibraryView, folderId: String?): Flow<Result<Boolean>>
}

@Singleton
class DefaultCardsRepository @Inject constructor(
    private val api: TeakApi,
    private val outbox: Outbox,
    private val copies: OfflineCopies,
) : CardsRepository {
    override fun page(query: CardQuery, cursor: String?, numItems: Int): Flow<Result<CardSummaryPage>> =
        combine(api.subscribe(listCall(query, cursor, numItems)), outbox.pendingEdits) { result, pending ->
            result.map { page -> page.withPending(pending, query.filters) }
        }

    override fun known(query: CardQuery, numItems: Int): CardSummaryPage? {
        knownPage(query, numItems)?.let { return it }
        val (favorites, types) = query.filters.let { it.favoritesOnly to it.types }
        if (query.copy(filters = query.filters.copy(favoritesOnly = false, types = emptyList())) != WHOLE_LIBRARY) return null
        val matching = knownPage(WHOLE_LIBRARY, numItems)?.page.orEmpty()
            .filter { (types.isEmpty() || it.type in types) && (!favorites || it.isFavorited == true) }
        return if (matching.isEmpty()) null else CardSummaryPage(matching, isDone = false)
    }

    private fun knownPage(query: CardQuery, numItems: Int): CardSummaryPage? {
        val call = listCall(query, null, numItems)
        val page = api.known(call.request)?.let { runCatching { call.decode(it) }.getOrNull() }
        return page?.withPending(outbox.pendingEdits.value, query.filters)
    }

    private fun listCall(query: CardQuery, cursor: String?, numItems: Int) = V1.listCards(
        buildList {
            add("limit" to numItems.toString())
            cursor?.let { add("cursor" to it) }
            addAll(query.filters.toListParams(query.search))
            query.folderId?.let { add("folder" to it) }
            query.range?.let {
                add("createdAfter" to it.start.toLong().toString())
                add("createdBefore" to (it.endExclusive.toLong() - 1).toString())
            }
        },
    )

    override fun card(id: String): Flow<Result<Card?>> {
        val shown = flow {
            copies.card(id)?.let { emit(Result.success(it)) }
            emitAll(
                api.subscribe(V1.getCard(id)).notFoundAsNull()
                    .onEach { result ->
                        if (result.isFailure) return@onEach
                        val card = result.getOrNull()
                        try {
                            if (card != null) copies.update(card) else copies.remove(id)
                        } catch (_: IOException) {
                        }
                    },
            )
        }
        val pending = outbox.pendingEdits.map { it[id].orEmpty() }.distinctUntilChanged()
        return combine(shown, pending) { result, changes ->
            if (changes.isEmpty()) result else result.map { card -> card?.let { PendingEdits.apply(it, changes, now()) } }
        }
    }

    override suspend fun setFavorite(id: String, favorite: Boolean) = apply(id, listOf(CardFieldChange.Favorite(favorite)))

    override suspend fun setArchived(id: String, archived: Boolean) = apply(id, listOf(CardFieldChange.Archive(archived)))

    override suspend fun setDone(id: String, done: Boolean) = apply(id, listOf(CardFieldChange.Done(done)))

    override suspend fun setPinned(id: String, pinned: Boolean) = api.send(V1.setCardPinned(id, pinned))

    override suspend fun recordOpened(id: String) {
        try {
            api.send(V1.recordCardOpened(id))
        } catch (_: TeakException) {
        }
    }

    override suspend fun revisitDeck(query: CardQuery, seen: List<String>, startOver: Boolean): CardSummaryPage {
        val params = query.filters.toListParams(query.search).groupBy({ it.first }, { it.second })
        val body = V1Wire.DealRevisitDeckBody(
            q = params["q"]?.single(),
            type = params["type"]?.map(V1Wire.CardType::of),
            favorited = query.filters.favoritesOnly.takeIf { it },
            style = params["style"],
            hue = params["hue"],
            hex = params["hex"],
            savedFrom = query.range?.start?.toDouble(),
            savedTo = query.range?.endExclusive?.toDouble(),
            folder = query.folderId,
            timeZone = ZoneId.systemDefault().id,
            seen = seen,
            startOver = startOver,
        )
        return api.send(V1.dealRevisitDeck(body)).withPending(outbox.pendingEdits.first(), query.filters)
    }

    override suspend fun recordRevisited(id: String, kept: Boolean) {
        try {
            api.send(V1.recordCardRevisited(id, kept))
        } catch (_: TeakException) {
        }
    }

    override suspend fun moveToTrash(id: String) = apply(id, listOf(CardFieldChange.MoveToTrash))

    override suspend fun restore(id: String) = apply(id, listOf(CardFieldChange.Restore))

    override suspend fun deleteForever(id: String) {
        api.send(V1.deleteCard(id, permanent = true))
        copies.remove(id)
    }

    override suspend fun emptyTrash(): TrashCount {
        val count = api.send(V1.emptyTrash())
        for (id in copies.kept.value) {
            if (copies.card(id)?.deleted != true) continue
            val result = withTimeoutOrNull(SERVER_CHECK_TIMEOUT_MS) {
                api.subscribe(V1.getCard(id)).notFoundAsNull().first()
            } ?: continue
            if (result.isFailure) continue
            val card = result.getOrNull()
            try {
                if (card == null || card.deleted) copies.remove(id) else copies.update(card)
            } catch (_: IOException) {
            }
        }
        return count
    }

    override fun trashCount(): Flow<Result<TrashCount>> = api.subscribe(V1.getTrashCount())

    override suspend fun bulk(action: BulkAction, ids: List<String>, tags: List<String>, folderId: String?): BulkResult = edits.withLock {
        val change = action.perCardChange()
        val batches = ids.distinct().chunked(MAX_BULK_CARD_IDS)
        val updated = mutableListOf<String>()
        val failed = mutableListOf<String>()
        for ((index, batch) in batches.withIndex()) {
            if (change != null && mustQueue()) {
                return@withLock queueBulk(change, batches.drop(index).flatten(), updated, failed)
            }
            val result = try {
                api.send(bulkCall(action, batch, tags, folderId))
            } catch (e: TeakException) {
                if (change == null || !e.isOffline) throw e
                return@withLock queueBulk(change, batches.drop(index).flatten(), updated, failed)
            }
            updated += result.updatedIds
            failed += result.failedIds
        }
        BulkResult(updated, failed)
    }

    private suspend fun queueBulk(change: CardFieldChange, ids: List<String>, updated: List<String>, failed: List<String>): BulkResult {
        outbox.add(ids.map { OutboxItem.Edit(OutboxItem.newId(), it, change) })
        return BulkResult(updated + ids, failed)
    }

    override suspend fun refresh(id: String): RefreshOutcome {
        val result = try {
            api.send(V1.refreshCard(id))
        } catch (e: TeakException) {
            if (e.isOffline || e.status == null || e.status >= 500) throw e
            return RefreshOutcome.Refused(e.message)
        }
        return if (result == "queued") RefreshOutcome.Queued else RefreshOutcome.Refused(null)
    }

    override suspend fun apply(id: String, changes: List<CardFieldChange>) = edits.withLock {
        if (mustQueue()) return@withLock queue(id, changes)
        for ((index, change) in changes.withIndex()) {
            try {
                api.send(V1.editCard(id, change))
            } catch (e: TeakException) {
                if (!e.isOffline) throw e
                return@withLock queue(id, changes.drop(index))
            }
        }
    }

    private suspend fun queue(id: String, changes: List<CardFieldChange>) =
        outbox.add(changes.map { OutboxItem.Edit(OutboxItem.newId(), id, it) })

    override suspend fun createFromText(text: String, source: String): String? {
        if (api.connectedNow) {
            return try {
                api.send(textCardCall(text, source))
            } catch (e: TeakException) {
                if (e.code == TeakException.CARD_LIMIT_REACHED) reportCardLimit()
                throw e
            }
        }
        outbox.add(listOf(OutboxItem.CreateText(OutboxItem.newId(), text, source = source)))
        return null
    }

    private suspend fun mustQueue(): Boolean = !api.connectedNow || outbox.hasPending()

    private val edits = Mutex()

    override val keptOffline: Flow<Set<String>> = copies.kept

    override suspend fun keepOffline(card: Card) = copies.keep(card)

    override suspend fun removeOfflineCopy(id: String) = copies.remove(id)

    override fun offlineFile(id: String): File? = copies.file(id)

    override val offlineChanges: Flow<Long> = copies.changes

    override fun linkTargets(ids: List<String>): Flow<Result<List<CardLinkTarget>>> = api.subscribe(V1.listCardLinkTargets(ids))

    override fun backlinks(id: String): Flow<Result<CardBacklinks>> = api.subscribe(V1.listCardBacklinks(id))

    override fun linkSuggestions(query: String, excludeCardId: String): Flow<Result<List<LinkedCard>>> =
        api.subscribe(V1.listCardLinkSuggestions(query, excludeCardId))

    override fun similarAnchor(id: String): Flow<Result<SimilarAnchor>> = api.subscribe(V1.getCardSimilarSummary(id))

    override fun viewHasHiddenCards(view: LibraryView, folderId: String?): Flow<Result<Boolean>> =
        api.subscribe(if (folderId != null) V1.getHiddenCards(null, folderId) else V1.getHiddenCards(view.wireName, null))

    private fun now(): Double = System.currentTimeMillis().toDouble()

    private fun CardSummaryPage.withPending(pending: Map<String, List<CardFieldChange>>, filters: LibraryFilters): CardSummaryPage {
        if (pending.isEmpty()) return this
        val now = now()
        return copy(
            page = page.mapNotNull { summary ->
                val changes = pending[summary.id] ?: return@mapNotNull summary
                if (PendingEdits.keepsInView(changes, filters)) PendingEdits.apply(summary, changes, now) else null
            },
        )
    }
}

internal fun textCardCall(text: String, source: String = CARD_SOURCE) = V1.createCard(textCardBody(text, source), clientFor(source))

internal fun textCardBody(text: String, source: String = CARD_SOURCE): V1Wire.CreateCardRequest {
    val resolved = LinkDetection.resolve(text)
    val link = resolved.type == CardType.Link
    return V1Wire.CreateCardRequest(
        content = resolved.content,
        source = source,
        cardType = if (link) CardType.Link.wireName else null,
        url = if (link) resolved.url else null,
    )
}

internal fun clientFor(source: String) = if (source == SHARE_INTENT_SOURCE) SHARE_INTENT_CLIENT else ANDROID_CLIENT

private fun bulkCall(action: BulkAction, cardIds: List<String>, tags: List<String>, folderId: String?) = when (action) {
    BulkAction.AddToFolder -> V1.addCardsToFolder(requireNotNull(folderId) { "Adding to a folder needs its id" }, cardIds)
    else -> {
        val operation = when (action) {
            BulkAction.Unfavorite -> "favorite"
            else -> action.wireName
        }
        V1.bulkCards(
            V1Wire.BulkCardOperation.entries.first { it.value == operation },
            cardIds.map { id ->
                buildJsonObject {
                    put("cardId", id)
                    when (action) {
                        BulkAction.Favorite -> put("isFavorited", true)
                        BulkAction.Unfavorite -> put("isFavorited", false)
                        BulkAction.AddTags, BulkAction.RemoveTags -> put("tags", JsonArray(tags.map(::JsonPrimitive)))
                        else -> Unit
                    }
                }
            },
        )
    }
}

private fun BulkAction.perCardChange(): CardFieldChange? = when (this) {
    BulkAction.Favorite -> CardFieldChange.Favorite(true)
    BulkAction.Unfavorite -> CardFieldChange.Favorite(false)
    BulkAction.Archive -> CardFieldChange.Archive(true)
    BulkAction.Unarchive -> CardFieldChange.Archive(false)
    BulkAction.Delete -> CardFieldChange.MoveToTrash
    BulkAction.Restore -> CardFieldChange.Restore
    BulkAction.AddTags, BulkAction.RemoveTags, BulkAction.AddToFolder -> null
}
