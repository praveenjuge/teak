package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.CardBacklinks
import com.praveenjuge.teak.core.model.CardFieldChange
import com.praveenjuge.teak.core.model.SimilarAnchor
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagOperationKind
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** A `/v1` request and how to read its answer. */
class V1Call<T>(val request: V1Request, val decode: (JsonElement) -> T)

/**
 * The `/v1` operations the app calls, built by `V1Wire.Requests` (generated from the Effect Schemas in packages/api):
 * each request's body is written by its generated model, and its answer read by one and turned into the app's own
 * models (`V1Models.kt`).
 */
object V1 {
    private val Req = V1Wire.Requests

    // Cards

    /** One page of cards, with what a grid tile shows (`include=metadata`) and whether each is still being worked on. */
    fun listCards(query: List<Pair<String, String>>) =
        read(Req.listCards(V1Wire.ListCardsQuery(include = "metadata,processing")).plusQuery(query)) { it.toSummaryPage() }

    /** A card, also from Trash. */
    fun getCard(id: String) = read(Req.getCard(id, V1Wire.GetCardQuery(includeTrashed = true))) { it.toCard() }

    /** Makes a card; answers its id. [client] is the `Teak-Client` it's saved from. */
    fun createCard(body: V1Wire.CreateCardRequest, client: String = ANDROID_CLIENT) =
        call(Req.createCard(body), client = client) { it.cardId }

    fun updateCard(id: String, body: V1Wire.UpdateCardRequest) = write(Req.updateCard(id, body))

    fun setCardFavorite(id: String, favorite: Boolean) =
        write(Req.setCardFavorite(id, V1Wire.FavoriteRequest(isFavorited = favorite)))

    /** Pins a card to the top of the library, or unpins it. Over the limit it fails with `PIN_LIMIT_REACHED`. */
    fun setCardPinned(id: String, pinned: Boolean) = write(Req.setCardPinned(id, V1Wire.PinRequest(isPinned = pinned)))

    /** Notes that the card was opened, for the Recently opened sort. Nothing else changes, so no view reads again. */
    fun recordCardOpened(id: String) = write(Req.recordCardOpened(id), refreshesViews = false)

    fun setCardDone(id: String, done: Boolean) =
        if (done) write(Req.markCardDone(id)) else write(Req.unmarkCardDone(id))

    /** Moves a card to Trash, or with [permanent] deletes one already there for good. */
    fun deleteCard(id: String, permanent: Boolean = false) =
        write(Req.deleteCard(id, V1Wire.DeleteCardQuery(permanent = if (permanent) true else null)))

    fun restoreCard(id: String) = write(Req.restoreCard(id))

    /** One edit to a card. Each is safe to send again: it leaves the card the same, so a lost reply can be retried. */
    fun editCard(id: String, change: CardFieldChange): V1Call<Unit> = when (change) {
        is CardFieldChange.Content -> updateCard(id, V1Wire.UpdateCardRequest(content = change.value))
        is CardFieldChange.Notes -> updateCard(id, V1Wire.UpdateCardRequest(notes = V1Wire.Clearable.of(change.value)))
        is CardFieldChange.Tags -> updateCard(id, V1Wire.UpdateCardRequest(tags = change.value))
        is CardFieldChange.RemoveAiTag -> updateCard(id, V1Wire.UpdateCardRequest(removeAiTags = listOf(change.tag)))
        is CardFieldChange.MetadataTitle -> updateCard(id, V1Wire.UpdateCardRequest(metadataTitle = V1Wire.Clearable.Value(change.value)))
        is CardFieldChange.Url -> updateCard(id, V1Wire.UpdateCardRequest(url = change.value))
        is CardFieldChange.AddColor -> updateCard(id, V1Wire.UpdateCardRequest(addColors = listOf(change.hex)))
        is CardFieldChange.RemoveColor -> updateCard(id, V1Wire.UpdateCardRequest(removeColors = listOf(change.hex)))
        is CardFieldChange.Archive -> updateCard(id, V1Wire.UpdateCardRequest(isArchived = change.value))
        is CardFieldChange.Favorite -> setCardFavorite(id, change.value)
        is CardFieldChange.Done -> setCardDone(id, change.value)
        CardFieldChange.MoveToTrash -> deleteCard(id)
        CardFieldChange.Restore -> restoreCard(id)
    }

    /** Asks Teak to read the card again; answers whether it was queued (`status`). */
    fun refreshCard(id: String) = call(Req.refreshCard(id)) { it.status }

    /** One operation on up to 100 cards; each item is `{ cardId, ... }`. */
    fun bulkCards(operation: V1Wire.BulkCardOperation, items: List<JsonObject>) =
        call(Req.bulkCards(V1Wire.BulkCardsRequest(items = items, operation = operation))) { it.toBulkResult() }

    fun addCardsToFolder(folderId: String, cardIds: List<String>) =
        call(Req.addCardsToFolder(folderId, V1Wire.FolderCardsRequest(cardIds))) { it.toBulkResult() }

    fun listCardLinkTargets(ids: List<String>) =
        read(Req.listCardLinkTargets(V1Wire.ListCardLinkTargetsQuery(id = ids))) { answer -> answer.items.map { it.toTarget() } }

    fun listCardBacklinks(id: String) = read(Req.listCardBacklinks(id)) { page ->
        CardBacklinks(page.items.mapNotNull { linkedCard(it.id, it.title, it.type.value) }, page.hasMore)
    }

    fun listCardLinkSuggestions(query: String, excludeCardId: String) =
        read(Req.listCardLinkSuggestions(V1Wire.ListCardLinkSuggestionsQuery(q = query, exclude = excludeCardId))) { answer ->
            answer.items.mapNotNull { linkedCard(it.id, it.title, it.type.value) }
        }

    fun getCardSimilarSummary(id: String) =
        read(Req.getCardSimilarSummary(id)) { SimilarAnchor(it.status.value, it.title) }

    /** Whether an empty library view (`all`, `favorites`, `archive`, `trash`) or folder hides cards. */
    fun getHiddenCards(view: String?, folderId: String?) =
        read(Req.getHiddenCards(V1Wire.GetHiddenCardsQuery(view = view?.let { V1Wire.GetHiddenCardsQuery.View.of(it) }, folder = folderId))) { it.hidden }

    fun getTrashCount() = read(Req.getTrashCount()) { it.toTrashCount() }

    fun emptyTrash() = call(Req.emptyTrash()) { it.toTrashCount() }

    /** Where to `PUT` a file, and the `fileKey` that makes it a card. */
    fun createUpload(fileName: String, fileSize: Long, mimeType: String, client: String) = call(
        Req.createUpload(V1Wire.CreateUploadRequest(fileName = fileName, fileSize = fileSize.toDouble(), mimeType = mimeType)),
        client = client,
    ) { it }

    // Folders

    fun listFolders() = read(Req.listFolders()) { answer -> answer.items.map { it.toFolder() } }

    fun getFolder(id: String) = read(Req.getFolder(id)) { it.toFolder() }

    fun createFolder(body: V1Wire.FolderCreateRequest) = call(Req.createFolder(body)) { it.toFolder() }

    fun updateFolder(id: String, body: V1Wire.FolderUpdateRequest) = call(Req.updateFolder(id, body)) { it.toFolder() }

    fun deleteFolder(id: String) = write(Req.deleteFolder(id))

    fun restoreFolder(id: String) = call(Req.restoreFolder(id)) { it.toFolder() }

    fun setCardFolders(cardId: String, folderIds: List<String>) =
        write(Req.setCardFolders(cardId, V1Wire.SetCardFoldersBody(folderIds)))

    // Tags

    /** Every tag with its count; null until Teak has counted them once. */
    fun getTagSummary() = read(Req.getTagSummary()) { it.summary?.toTagSummary() }

    fun requestTagSummary() = write(Req.requestTagSummary())

    /** Starts renaming, merging or deleting a tag on every card. */
    fun startTagOperation(kind: TagOperationKind, from: String, to: String?): V1Call<TagOperation> = when (kind) {
        TagOperationKind.Rename -> call(Req.renameTag(V1Wire.RenameTagBody(from = from, to = to.orEmpty()))) { it.toTagOperation() }
        TagOperationKind.Merge -> call(Req.mergeTags(V1Wire.MergeTagsBody(from = from, into = to.orEmpty()))) { it.toTagOperation() }
        TagOperationKind.Delete -> call(Req.deleteTag(V1Wire.DeleteTagBody(tag = from))) { it.toTagOperation() }
    }

    fun getTagOperation(id: String) = read(Req.getTagOperation(id)) { it.toTagOperation() }

    // Account

    fun getMe() = read(Req.getMe()) { it.data }

    /** Sign-in settings and the oldest app versions Teak serves; needs no sign-in. */
    fun getAuthConfig() = read(Req.getAuthConfig()) { it.toAuthMode() }

    fun updateMe(locale: String) = write(Req.updateMe(V1Wire.UpdateMeBody(locale)))

    fun deleteMe() = write(Req.deleteMe())

    fun revokeSession(sessionId: String) = write(Req.revokeSession(sessionId))

    /** A read: a `GET`, which a live view repeats. */
    private fun <A, T> read(request: V1Wire.Request<Unit, A>, decode: (A) -> T) = call(request, decode = decode)

    /** A request whose answer is read into its generated model, then by [decode]. */
    private fun <B, A, T> call(
        request: V1Wire.Request<B, A>,
        client: String = ANDROID_CLIENT,
        decode: (A) -> T,
    ) = V1Call(v1Request(request, client, refreshesViews = true)) {
        decode(teakJson.decodeFromJsonElement(request.operation.answer, it))
    }

    /** A write whose answer the app doesn't read. */
    private fun <B, A> write(request: V1Wire.Request<B, A>, refreshesViews: Boolean = true) =
        V1Call(v1Request(request, ANDROID_CLIENT, refreshesViews)) { }

    /** The request with more query items after its own, such as a library view's search. */
    private fun <B, A> V1Wire.Request<B, A>.plusQuery(items: List<Pair<String, String>>) =
        V1Wire.Request(operation, parameters, query + items, body)

    private fun <B, A> v1Request(request: V1Wire.Request<B, A>, client: String, refreshesViews: Boolean): V1Request {
        val operation = request.operation
        return V1Request(
            operation = operation.id,
            method = operation.method,
            // Filled in as they are: HttpTeakApi encodes each path segment.
            path = request.parameters.entries.fold(operation.path) { path, (name, value) -> path.replace("{$name}", value) },
            query = request.query,
            body = request.body?.let { teakJson.encodeToJsonElement(operation.body, it) },
            client = client,
            refreshesViews = refreshesViews,
        )
    }
}

fun <T> TeakApi.subscribe(call: V1Call<T>): Flow<Result<T>> =
    subscribe(call.request).map { result -> result.mapCatching(call.decode) }

suspend fun <T> TeakApi.send(call: V1Call<T>): T = call.decode(write(call.request))

/** A read whose `404` means there's nothing: the card or folder is gone, or isn't the account's. */
fun <T : Any> Flow<Result<T>>.notFoundAsNull(): Flow<Result<T?>> = map { result ->
    result.fold({ Result.success(it) }, { error -> if ((error as? TeakException)?.isNotFound == true) Result.success(null) else Result.failure(error) })
}
