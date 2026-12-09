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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

internal const val CARD_SOURCE = "android"

/** The `source` of a card saved from the system share sheet. */
const val SHARE_INTENT_SOURCE = "share_intent"

private const val SERVER_CHECK_TIMEOUT_MS = 5_000L

data class CardQuery(
    val search: String = "",
    val range: CreatedAtRange? = null,
    val filters: LibraryFilters = LibraryFilters.Empty,
    val folderId: String? = null,
)

/** The library views `GET /v1/cards/hidden` knows. */
enum class LibraryView(val wireName: String) { All("all"), Favorites("favorites"), Archive("archive"), Trash("trash") }

/**
 * Cards on the server, with edits made offline laid over them until they're sent. Single-card edits, and bulk ones
 * that act on each card alone, wait in the [Outbox] when Teak is offline instead of failing; anything else that
 * needs the server fails offline with [TeakException.OFFLINE].
 */
interface CardsRepository {
    /** One page of [numItems] cards from [cursor]. */
    fun page(query: CardQuery, cursor: String?, numItems: Int): Flow<Result<CardSummaryPage>>

    /** The full card, or null when it's gone or belongs to someone else. A card kept offline shows at once. */
    fun card(id: String): Flow<Result<Card?>>

    suspend fun setFavorite(id: String, favorite: Boolean)
    suspend fun setArchived(id: String, archived: Boolean)
    suspend fun setDone(id: String, done: Boolean)

    /** Pins or unpins a card. It needs the server, which may refuse with `PIN_LIMIT_REACHED`. */
    suspend fun setPinned(id: String, pinned: Boolean)

    /** Notes that the card was opened, for the Recently opened sort; best-effort, so it never fails. */
    suspend fun recordOpened(id: String)
    suspend fun moveToTrash(id: String)
    suspend fun restore(id: String)
    suspend fun deleteForever(id: String)

    /** Deletes every card in Trash forever, page by page on the server. Returns how many it will delete. */
    suspend fun emptyTrash(): TrashCount

    /** Every card in Trash, hidden ones too, live; `more` when the count stopped before the end. */
    fun trashCount(): Flow<Result<TrashCount>>

    /** One action on many cards, in batches the backend accepts. Cards that failed come back in `failedIds`. */
    suspend fun bulk(action: BulkAction, ids: List<String>, tags: List<String> = emptyList(), folderId: String? = null): BulkResult

    /** Runs the card's processing again for fresh details, or says why it can't right now. */
    suspend fun refresh(id: String): RefreshOutcome

    suspend fun apply(id: String, changes: List<CardFieldChange>)

    /** The new card's id, or null when Teak is offline and the text waits to be saved. */
    suspend fun createFromText(text: String, source: String = CARD_SOURCE): String?

    val keptOffline: Flow<Set<String>>

    suspend fun keepOffline(card: Card)

    suspend fun removeOfflineCopy(id: String)

    fun offlineFile(id: String): File?

    /** Goes up whenever a kept card or its file changes, so a screen showing [offlineFile] reads it again. */
    val offlineChanges: Flow<Long>

    fun linkTargets(ids: List<String>): Flow<Result<List<CardLinkTarget>>>
    fun backlinks(id: String): Flow<Result<CardBacklinks>>

    /** Cards the `[[` picker offers for [query]: never Trash or [excludeCardId]; hidden ones only for a revealing tag. */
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
    override fun page(query: CardQuery, cursor: String?, numItems: Int): Flow<Result<CardSummaryPage>> {
        val params = buildList {
            add("limit" to numItems.toString())
            cursor?.let { add("cursor" to it) }
            addAll(query.filters.toListParams(query.search))
            query.folderId?.let { add("folder" to it) }
            query.range?.let {
                add("createdAfter" to it.start.toLong().toString())
                // `createdBefore` includes its moment; the range ends just before its end.
                add("createdBefore" to (it.endExclusive.toLong() - 1).toString())
            }
        }
        return combine(api.subscribe(V1.listCards(params)), outbox.pendingEdits) { result, pending ->
            result.map { page -> page.withPending(pending, query.filters) }
        }
    }

    override fun card(id: String): Flow<Result<Card?>> {
        val shown = flow {
            copies.card(id)?.let { emit(Result.success(it)) }
            emitAll(
                api.subscribe(V1.getCard(id)).notFoundAsNull()
                    // Refreshing the kept copy is best-effort: a full disk mustn't stop the card's updates.
                    .onEach { result ->
                        if (result.isFailure) return@onEach
                        val card = result.getOrNull()
                        try {
                            // "Not found" means it was deleted for good, so is its copy.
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

    override suspend fun moveToTrash(id: String) = apply(id, listOf(CardFieldChange.MoveToTrash))

    override suspend fun restore(id: String) = apply(id, listOf(CardFieldChange.Restore))

    override suspend fun deleteForever(id: String) {
        api.send(V1.deleteCard(id, permanent = true))
        copies.remove(id)
    }

    override suspend fun emptyTrash(): TrashCount {
        val count = api.send(V1.emptyTrash())
        // Kept cards in Trash are being deleted for good, so their copies go too. A saved copy can be out of date (a
        // card restored on another device), so the server says which ones are still in Trash.
        for (id in copies.kept.value) {
            if (copies.card(id)?.deleted != true) continue
            val result = withTimeoutOrNull(SERVER_CHECK_TIMEOUT_MS) {
                api.subscribe(V1.getCard(id)).notFoundAsNull().first()
            } ?: continue
            if (result.isFailure) continue
            val card = result.getOrNull()
            // Trash is already empty on the server, so a disk error here mustn't report it as failed.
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

    /** Offline, an action that changes each card on its own waits as one edit per card. */
    private suspend fun queueBulk(change: CardFieldChange, ids: List<String>, updated: List<String>, failed: List<String>): BulkResult {
        outbox.add(ids.map { OutboxItem.Edit(OutboxItem.newId(), it, change) })
        return BulkResult(updated + ids, failed)
    }

    override suspend fun refresh(id: String): RefreshOutcome {
        val result = try {
            api.send(V1.refreshCard(id))
        } catch (e: TeakException) {
            // Refused with words for people, such as a card that can't be refreshed yet.
            if (e.isOffline || e.status == null || e.status >= 500) throw e
            return RefreshOutcome.Refused(e.message)
        }
        val status = (result["status"] as? JsonPrimitive)?.contentOrNull
        return if (status == "queued") RefreshOutcome.Queued else RefreshOutcome.Refused(null)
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

    /**
     * Text waits only when the device is offline before it's sent. Making a card isn't safe to send twice, so one whose
     * connection drops mid-call fails as offline instead of waiting: the server may already have saved it.
     */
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

    /**
     * An edit waits while the device is offline, as it's sent the moment it's back, and behind an edit that's still
     * waiting, so the server gets them in the order they were made.
     */
    private suspend fun mustQueue(): Boolean = !api.connectedNow || outbox.hasPending()

    /** Edits go one at a time, so two made together reach the server, or the outbox, in the order they were made. */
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

/**
 * `POST /v1/cards` for typed or shared text: a link when it's just an address, a note otherwise. Text from the share
 * sheet names it as its `Teak-Client`.
 */
internal fun textCardCall(text: String, source: String = CARD_SOURCE) = V1.createCard(textCardBody(text, source), clientFor(source))

internal fun textCardBody(text: String, source: String = CARD_SOURCE): JsonObject {
    val resolved = LinkDetection.resolve(text)
    return buildJsonObject {
        put("content", resolved.content)
        put("source", source)
        if (resolved.type == CardType.Link) {
            put("cardType", CardType.Link.wireName)
            resolved.url?.let { put("url", it) }
        }
    }
}

/** The `Teak-Client` a card saved from [source] names. */
internal fun clientFor(source: String) = if (source == SHARE_INTENT_SOURCE) SHARE_INTENT_CLIENT else ANDROID_CLIENT

/** `POST /v1/cards/bulk` for one batch, or `POST /v1/folders/{id}/cards` to add it to a folder. */
private fun bulkCall(action: BulkAction, cardIds: List<String>, tags: List<String>, folderId: String?) = when (action) {
    BulkAction.AddToFolder -> V1.addCardsToFolder(requireNotNull(folderId) { "Adding to a folder needs its id" }, cardIds)
    else -> {
        val operation = when (action) {
            BulkAction.Unfavorite -> "favorite"
            else -> action.wireName
        }
        V1.bulkCards(
            operation,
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

/** The single-card edit a bulk action makes on each card, when it makes the same one on every card. */
private fun BulkAction.perCardChange(): CardFieldChange? = when (this) {
    BulkAction.Favorite -> CardFieldChange.Favorite(true)
    BulkAction.Unfavorite -> CardFieldChange.Favorite(false)
    BulkAction.Archive -> CardFieldChange.Archive(true)
    BulkAction.Unarchive -> CardFieldChange.Archive(false)
    BulkAction.Delete -> CardFieldChange.MoveToTrash
    BulkAction.Restore -> CardFieldChange.Restore
    BulkAction.AddTags, BulkAction.RemoveTags, BulkAction.AddToFolder -> null
}
