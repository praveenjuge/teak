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

class V1Call<T>(val request: V1Request, val decode: (JsonElement) -> T)

object V1 {
    private val Req = V1Wire.Requests


    fun listCards(query: List<Pair<String, String>>) =
        read(Req.listCards(V1Wire.ListCardsQuery(include = "metadata,processing")).plusQuery(query)) { it.toSummaryPage() }

    fun getCard(id: String) = read(Req.getCard(id, V1Wire.GetCardQuery(includeTrashed = true))) { it.toCard() }

    fun createCard(body: V1Wire.CreateCardRequest, client: String = ANDROID_CLIENT) =
        call(Req.createCard(body), client = client) { it.cardId }

    fun updateCard(id: String, body: V1Wire.UpdateCardRequest) = write(Req.updateCard(id, body))

    fun setCardFavorite(id: String, favorite: Boolean) =
        write(Req.setCardFavorite(id, V1Wire.FavoriteRequest(isFavorited = favorite)))

    fun setCardPinned(id: String, pinned: Boolean) = write(Req.setCardPinned(id, V1Wire.PinRequest(isPinned = pinned)))

    fun recordCardOpened(id: String) = write(Req.recordCardOpened(id), refreshesViews = false)

    /** Deals cards and changes none, so no view reads again. */
    fun dealRevisitDeck(body: V1Wire.DealRevisitDeckBody) =
        call(Req.dealRevisitDeck(body), refreshesViews = false) { it.toSummaryPage() }

    fun recordCardRevisited(id: String, kept: Boolean) =
        write(Req.recordCardRevisited(id, V1Wire.RecordCardRevisitedBody(kept)), refreshesViews = false)

    fun setCardDone(id: String, done: Boolean) =
        if (done) write(Req.markCardDone(id)) else write(Req.unmarkCardDone(id))

    fun deleteCard(id: String, permanent: Boolean = false) =
        write(Req.deleteCard(id, V1Wire.DeleteCardQuery(permanent = if (permanent) true else null)))

    fun restoreCard(id: String) = write(Req.restoreCard(id))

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

    fun refreshCard(id: String) = call(Req.refreshCard(id)) { it.status }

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

    fun getHiddenCards(view: String?, folderId: String?) =
        read(Req.getHiddenCards(V1Wire.GetHiddenCardsQuery(view = view?.let { V1Wire.GetHiddenCardsQuery.View.of(it) }, folder = folderId))) { it.hidden }

    fun getTrashCount() = read(Req.getTrashCount()) { it.toTrashCount() }

    fun emptyTrash() = call(Req.emptyTrash()) { it.toTrashCount() }

    fun createUpload(fileName: String, fileSize: Long, mimeType: String, card: V1Wire.UploadCard, client: String) = call(
        Req.createUpload(V1Wire.CreateUploadRequest(fileName, fileSize.toDouble(), mimeType, card)),
        client = client,
    ) { it }

    /** Changes no card, so no view reads again. */
    fun prepareMultipartUpload(body: V1Wire.PrepareMultipartUploadBody, client: String) =
        call(Req.prepareMultipartUpload(body), client = client, refreshesViews = false) { it }

    fun recordMultipartPart(sessionId: String, body: V1Wire.RecordMultipartPartBody) =
        write(Req.recordMultipartPart(sessionId, body), refreshesViews = false)

    fun completeMultipartUpload(sessionId: String, client: String) =
        call(Req.completeMultipartUpload(sessionId), client = client) { it }


    fun listFolders() = read(Req.listFolders()) { answer -> answer.items.map { it.toFolder() } }

    fun getFolder(id: String) = read(Req.getFolder(id)) { it.toFolder() }

    fun createFolder(body: V1Wire.FolderCreateRequest) = call(Req.createFolder(body)) { it.toFolder() }

    fun updateFolder(id: String, body: V1Wire.FolderUpdateRequest) = call(Req.updateFolder(id, body)) { it.toFolder() }

    fun deleteFolder(id: String) = write(Req.deleteFolder(id))

    fun restoreFolder(id: String) = call(Req.restoreFolder(id)) { it.toFolder() }

    fun setCardFolders(cardId: String, folderIds: List<String>) =
        write(Req.setCardFolders(cardId, V1Wire.SetCardFoldersBody(folderIds)))


    fun getTagSummary() = read(Req.getTagSummary()) { it.summary?.toTagSummary() }

    fun startTagOperation(kind: TagOperationKind, from: String, to: String?): V1Call<TagOperation> = when (kind) {
        TagOperationKind.Rename -> call(Req.renameTag(V1Wire.RenameTagBody(from = from, to = to.orEmpty()))) { it.toTagOperation() }
        TagOperationKind.Merge -> call(Req.mergeTags(V1Wire.MergeTagsBody(from = from, into = to.orEmpty()))) { it.toTagOperation() }
        TagOperationKind.Delete -> call(Req.deleteTag(V1Wire.DeleteTagBody(tag = from))) { it.toTagOperation() }
    }

    fun getTagOperation(id: String) = read(Req.getTagOperation(id)) { it.toTagOperation() }


    fun getMe() = read(Req.getMe()) { it.data }

    fun getAuthConfig() = read(Req.getAuthConfig()) { it.toAuthMode() }

    fun updateMe(locale: String) = write(Req.updateMe(V1Wire.UpdateMeBody(locale)))

    fun deleteMe() = write(Req.deleteMe())

    fun revokeSession(sessionId: String) = write(Req.revokeSession(sessionId))

    private fun <A, T> read(request: V1Wire.Request<Unit, A>, decode: (A) -> T) = call(request, decode = decode)

    private fun <B, A, T> call(
        request: V1Wire.Request<B, A>,
        client: String = ANDROID_CLIENT,
        refreshesViews: Boolean = true,
        decode: (A) -> T,
    ) = V1Call(v1Request(request, client, refreshesViews)) {
        decode(teakJson.decodeFromJsonElement(request.operation.answer, it))
    }

    private fun <B, A> write(request: V1Wire.Request<B, A>, refreshesViews: Boolean = true) =
        V1Call(v1Request(request, ANDROID_CLIENT, refreshesViews)) { }

    private fun <B, A> V1Wire.Request<B, A>.plusQuery(items: List<Pair<String, String>>) =
        V1Wire.Request(operation, parameters, query + items, body)

    private fun <B, A> v1Request(request: V1Wire.Request<B, A>, client: String, refreshesViews: Boolean): V1Request {
        val operation = request.operation
        return V1Request(
            operation = operation.id,
            method = operation.method,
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

fun <T : Any> Flow<Result<T>>.notFoundAsNull(): Flow<Result<T?>> = map { result ->
    result.fold({ Result.success(it) }, { error -> if ((error as? TeakException)?.isNotFound == true) Result.success(null) else Result.failure(error) })
}
