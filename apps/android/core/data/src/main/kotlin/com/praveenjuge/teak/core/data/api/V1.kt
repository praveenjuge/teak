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
 * The `/v1` operations the app calls, from `V1Wire.Operations` (generated from the Effect Schemas in packages/api):
 * each request's body is written by its generated model, and its answer read by one and turned into the app's own
 * models (`V1Models.kt`).
 */
object V1 {
    private val Ops = V1Wire.Operations

    // Cards

    /** One page of cards, with what a grid tile shows (`include=metadata`) and whether each is still being worked on. */
    fun listCards(query: List<Pair<String, String>>) =
        read(Ops.listCards, query = query + ("include" to "metadata,processing")) { it.toSummaryPage() }

    /** A card, also from Trash. */
    fun getCard(id: String) = read(Ops.getCard, "cardId" to id, query = listOf("includeTrashed" to "true")) { it.toCard() }

    /** Makes a card; answers its id. [client] is the `Teak-Client` it's saved from. */
    fun createCard(body: V1Wire.CreateCardRequest, client: String = ANDROID_CLIENT) =
        call(Ops.createCard, body = body, client = client) { it.cardId }

    fun updateCard(id: String, body: V1Wire.UpdateCardRequest) = write(Ops.updateCard, "cardId" to id, body = body)

    fun setCardFavorite(id: String, favorite: Boolean) =
        write(Ops.setCardFavorite, "cardId" to id, body = V1Wire.FavoriteRequest(isFavorited = favorite))

    /** Pins a card to the top of the library, or unpins it. Over the limit it fails with `PIN_LIMIT_REACHED`. */
    fun setCardPinned(id: String, pinned: Boolean) = write(Ops.setCardPinned, "cardId" to id, body = V1Wire.PinRequest(isPinned = pinned))

    /** Notes that the card was opened, for the Recently opened sort. Nothing else changes, so no view reads again. */
    fun recordCardOpened(id: String) = write(Ops.recordCardOpened, "cardId" to id, refreshesViews = false)

    fun setCardDone(id: String, done: Boolean) =
        if (done) write(Ops.markCardDone, "cardId" to id) else write(Ops.unmarkCardDone, "cardId" to id)

    /** Moves a card to Trash, or with [permanent] deletes one already there for good. */
    fun deleteCard(id: String, permanent: Boolean = false) =
        write(Ops.deleteCard, "cardId" to id, query = if (permanent) listOf("permanent" to "true") else emptyList())

    fun restoreCard(id: String) = write(Ops.restoreCard, "cardId" to id)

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
    fun refreshCard(id: String) = call(Ops.refreshCard, "cardId" to id) { it.status }

    /** One operation on up to 100 cards; each item is `{ cardId, ... }`. */
    fun bulkCards(operation: V1Wire.BulkCardOperation, items: List<JsonObject>) =
        call(Ops.bulkCards, body = V1Wire.BulkCardsRequest(items = items, operation = operation)) { it.toBulkResult() }

    fun addCardsToFolder(folderId: String, cardIds: List<String>) =
        call(Ops.addCardsToFolder, "folderId" to folderId, body = V1Wire.FolderCardsRequest(cardIds)) { it.toBulkResult() }

    fun listCardLinkTargets(ids: List<String>) =
        read(Ops.listCardLinkTargets, query = ids.map { "id" to it }) { answer -> answer.items.map { it.toTarget() } }

    fun listCardBacklinks(id: String) = read(Ops.listCardBacklinks, "cardId" to id) { page ->
        CardBacklinks(page.items.mapNotNull { linkedCard(it.id, it.title, it.type.value) }, page.hasMore)
    }

    fun listCardLinkSuggestions(query: String, excludeCardId: String) =
        read(Ops.listCardLinkSuggestions, query = listOf("q" to query, "exclude" to excludeCardId)) { answer ->
            answer.items.mapNotNull { linkedCard(it.id, it.title, it.type.value) }
        }

    fun getCardSimilarSummary(id: String) =
        read(Ops.getCardSimilarSummary, "cardId" to id) { SimilarAnchor(it.status.value, it.title) }

    /** Whether an empty library view (`all`, `favorites`, `archive`, `trash`) or folder hides cards. */
    fun getHiddenCards(view: String?, folderId: String?) =
        read(Ops.getHiddenCards, query = listOfNotNull(view?.let { "view" to it }, folderId?.let { "folder" to it })) { it.hidden }

    fun getTrashCount() = read(Ops.getTrashCount) { it.toTrashCount() }

    fun emptyTrash() = call(Ops.emptyTrash) { it.toTrashCount() }

    /** Where to `PUT` a file, and the `fileKey` that makes it a card. */
    fun createUpload(fileName: String, fileSize: Long, mimeType: String, client: String) = call(
        Ops.createUpload,
        body = V1Wire.CreateUploadRequest(fileName = fileName, fileSize = fileSize.toDouble(), mimeType = mimeType),
        client = client,
    ) { it }

    // Folders

    fun listFolders() = read(Ops.listFolders) { answer -> answer.items.map { it.toFolder() } }

    fun getFolder(id: String) = read(Ops.getFolder, "folderId" to id) { it.toFolder() }

    fun createFolder(body: V1Wire.FolderCreateRequest) = call(Ops.createFolder, body = body) { it.toFolder() }

    fun updateFolder(id: String, body: V1Wire.FolderUpdateRequest) = call(Ops.updateFolder, "folderId" to id, body = body) { it.toFolder() }

    fun deleteFolder(id: String) = write(Ops.deleteFolder, "folderId" to id)

    fun restoreFolder(id: String) = call(Ops.restoreFolder, "folderId" to id) { it.toFolder() }

    fun setCardFolders(cardId: String, folderIds: List<String>) =
        write(Ops.setCardFolders, "cardId" to cardId, body = V1Wire.SetCardFoldersBody(folderIds))

    // Tags

    /** Every tag with its count; null until Teak has counted them once. */
    fun getTagSummary() = read(Ops.getTagSummary) { it.summary?.toTagSummary() }

    fun requestTagSummary() = write(Ops.requestTagSummary)

    /** Starts renaming, merging or deleting a tag on every card. */
    fun startTagOperation(kind: TagOperationKind, from: String, to: String?): V1Call<TagOperation> = when (kind) {
        TagOperationKind.Rename -> call(Ops.renameTag, body = V1Wire.RenameTagBody(from = from, to = to.orEmpty())) { it.toTagOperation() }
        TagOperationKind.Merge -> call(Ops.mergeTags, body = V1Wire.MergeTagsBody(from = from, into = to.orEmpty())) { it.toTagOperation() }
        TagOperationKind.Delete -> call(Ops.deleteTag, body = V1Wire.DeleteTagBody(tag = from)) { it.toTagOperation() }
    }

    fun getTagOperation(id: String) = read(Ops.getTagOperation, "operationId" to id) { it.toTagOperation() }

    // Account

    fun getMe() = read(Ops.getMe) { it.data }

    /** Sign-in settings and the oldest app versions Teak serves; needs no sign-in. */
    fun getAuthConfig() = read(Ops.getAuthConfig) { it.toAuthMode() }

    fun updateMe(locale: String) = write(Ops.updateMe, body = V1Wire.UpdateMeBody(locale))

    fun deleteMe() = write(Ops.deleteMe)

    fun revokeSession(sessionId: String) = write(Ops.revokeSession, "sessionId" to sessionId)

    /** A read: a `GET`, which a live view repeats. */
    private fun <A, T> read(
        operation: V1Wire.Operation<Unit, A>,
        vararg parameters: Pair<String, String>,
        query: List<Pair<String, String>> = emptyList(),
        decode: (A) -> T,
    ) = call(operation, *parameters, query = query, decode = decode)

    /** A request whose answer is read into its generated model, then by [decode]. */
    private fun <B, A, T> call(
        operation: V1Wire.Operation<B, A>,
        vararg parameters: Pair<String, String>,
        query: List<Pair<String, String>> = emptyList(),
        body: B? = null,
        client: String = ANDROID_CLIENT,
        decode: (A) -> T,
    ) = V1Call(request(operation, parameters, query, body, client, refreshesViews = true)) {
        decode(teakJson.decodeFromJsonElement(operation.answer, it))
    }

    /** A write whose answer the app doesn't read. */
    private fun <B, A> write(
        operation: V1Wire.Operation<B, A>,
        vararg parameters: Pair<String, String>,
        query: List<Pair<String, String>> = emptyList(),
        body: B? = null,
        refreshesViews: Boolean = true,
    ) = V1Call(request(operation, parameters, query, body, ANDROID_CLIENT, refreshesViews)) { }

    private fun <B, A> request(
        operation: V1Wire.Operation<B, A>,
        parameters: Array<out Pair<String, String>>,
        query: List<Pair<String, String>>,
        body: B?,
        client: String,
        refreshesViews: Boolean,
    ) = V1Request(
        operation = operation.id,
        method = operation.method,
        // Filled in as they are: HttpTeakApi encodes each path segment.
        path = parameters.fold(operation.path) { path, (name, value) -> path.replace("{$name}", value) },
        query = query,
        body = body?.let { teakJson.encodeToJsonElement(operation.body, it) },
        client = client,
        refreshesViews = refreshesViews,
    )
}

fun <T> TeakApi.subscribe(call: V1Call<T>): Flow<Result<T>> =
    subscribe(call.request).map { result -> result.mapCatching(call.decode) }

suspend fun <T> TeakApi.send(call: V1Call<T>): T = call.decode(write(call.request))

/** A read whose `404` means there's nothing: the card or folder is gone, or isn't the account's. */
fun <T : Any> Flow<Result<T>>.notFoundAsNull(): Flow<Result<T?>> = map { result ->
    result.fold({ Result.success(it) }, { error -> if ((error as? TeakException)?.isNotFound == true) Result.success(null) else Result.failure(error) })
}
