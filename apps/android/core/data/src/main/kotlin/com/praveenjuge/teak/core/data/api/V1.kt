package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.AuthMode
import com.praveenjuge.teak.core.model.BulkResult
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardBacklinks
import com.praveenjuge.teak.core.model.CardFieldChange
import com.praveenjuge.teak.core.model.CardLinkTarget
import com.praveenjuge.teak.core.model.CardSummaryPage
import com.praveenjuge.teak.core.model.CurrentUser
import com.praveenjuge.teak.core.model.Folder
import com.praveenjuge.teak.core.model.LinkedCard
import com.praveenjuge.teak.core.model.SimilarAnchor
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagOperationKind
import com.praveenjuge.teak.core.model.TagSummary
import com.praveenjuge.teak.core.model.TrashCount
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A `/v1` request and how to read its answer. */
class V1Call<T>(val request: V1Request, val decode: (JsonElement) -> T)

/**
 * The `/v1` operations the app calls, by their OpenAPI `operationId` (`packages/shared/publicApiContract.ts`), with
 * answers read into the app's own models. The wire shapes are in `V1Models.kt`.
 */
object V1 {
    // Cards

    /** One page of cards, with what a grid tile shows (`include=metadata`) and whether each is still being worked on. */
    fun listCards(query: List<Pair<String, String>>) =
        get("listCards", "/v1/cards", query + ("include" to "metadata,processing")) { decode(V1CardPage.serializer(), it).toSummaryPage() }

    /** A card, also from Trash. */
    fun getCard(id: String) = get("getCard", "/v1/cards/$id", listOf("includeTrashed" to "true")) { decode(V1Card.serializer(), it).toCard() }

    /** Makes a card; answers its id. [client] is the `Teak-Client` it's saved from. */
    fun createCard(body: JsonObject, client: String = ANDROID_CLIENT) =
        V1Call(V1Request("createCard", "POST", "/v1/cards", body = body, client = client)) { (it as JsonObject).string("cardId").orEmpty() }

    fun updateCard(id: String, body: JsonObject) = unit("updateCard", "PATCH", "/v1/cards/$id", body)

    fun setCardFavorite(id: String, favorite: Boolean) =
        unit("setCardFavorite", "PATCH", "/v1/cards/$id/favorite", buildJsonObject { put("isFavorited", favorite) })

    /** Pins a card to the top of the library, or unpins it. Over the limit it fails with `PIN_LIMIT_REACHED`. */
    fun setCardPinned(id: String, pinned: Boolean) =
        unit("setCardPinned", "PATCH", "/v1/cards/$id/pin", buildJsonObject { put("isPinned", pinned) })

    /** Notes that the card was opened, for the Recently opened sort. Nothing else changes, so no view reads again. */
    fun recordCardOpened(id: String) =
        V1Call(V1Request("recordCardOpened", "POST", "/v1/cards/$id/opened", refreshesViews = false)) { }

    fun setCardDone(id: String, done: Boolean) =
        if (done) unit("markCardDone", "POST", "/v1/cards/$id/done") else unit("unmarkCardDone", "DELETE", "/v1/cards/$id/done")

    /** Moves a card to Trash, or with [permanent] deletes one already there for good. */
    fun deleteCard(id: String, permanent: Boolean = false) =
        unit("deleteCard", "DELETE", "/v1/cards/$id", query = if (permanent) listOf("permanent" to "true") else emptyList())

    fun restoreCard(id: String) = unit("restoreCard", "POST", "/v1/cards/$id/restore")

    /** One edit to a card. Each is safe to send again: it leaves the card the same, so a lost reply can be retried. */
    fun editCard(id: String, change: CardFieldChange): V1Call<Unit> = when (change) {
        is CardFieldChange.Content -> updateCard(id, buildJsonObject { put("content", change.value) })
        is CardFieldChange.Notes -> updateCard(id, buildJsonObject { put("notes", change.value) })
        is CardFieldChange.Tags -> updateCard(id, buildJsonObject { put("tags", strings(change.value)) })
        is CardFieldChange.RemoveAiTag -> updateCard(id, buildJsonObject { put("removeAiTags", strings(listOf(change.tag))) })
        is CardFieldChange.MetadataTitle -> updateCard(id, buildJsonObject { put("metadataTitle", change.value) })
        is CardFieldChange.Url -> updateCard(id, buildJsonObject { put("url", change.value) })
        is CardFieldChange.AddColor -> updateCard(id, buildJsonObject { put("addColors", strings(listOf(change.hex))) })
        is CardFieldChange.RemoveColor -> updateCard(id, buildJsonObject { put("removeColors", strings(listOf(change.hex))) })
        is CardFieldChange.Archive -> updateCard(id, buildJsonObject { put("isArchived", change.value) })
        is CardFieldChange.Favorite -> setCardFavorite(id, change.value)
        is CardFieldChange.Done -> setCardDone(id, change.value)
        CardFieldChange.MoveToTrash -> deleteCard(id)
        CardFieldChange.Restore -> restoreCard(id)
    }

    fun refreshCard(id: String) = V1Call(V1Request("refreshCard", "POST", "/v1/cards/$id/refresh")) { it as? JsonObject ?: JsonObject(emptyMap()) }

    /** One operation on up to 100 cards; each item is `{ cardId, ... }`. */
    fun bulkCards(operation: String, items: List<JsonObject>) = V1Call(
        V1Request("bulkCards", "POST", "/v1/cards/bulk", body = buildJsonObject { put("operation", operation); put("items", JsonArray(items)) }),
    ) { decode(V1BulkResult.serializer(), it).toBulkResult() }

    fun addCardsToFolder(folderId: String, cardIds: List<String>) = V1Call(
        V1Request("addCardsToFolder", "POST", "/v1/folders/$folderId/cards", body = buildJsonObject { put("cardIds", strings(cardIds)) }),
    ) { decode(BulkResult.serializer(), it) }

    fun listCardLinkTargets(ids: List<String>) =
        get("listCardLinkTargets", "/v1/cards/link-targets", ids.map { "id" to it }) { decode(V1Items.serializer(CardLinkTarget.serializer()), it).items }

    fun listCardBacklinks(id: String) =
        get("listCardBacklinks", "/v1/cards/$id/backlinks") { decode(V1Backlinks.serializer(), it).let { page -> CardBacklinks(page.items, page.hasMore) } }

    fun listCardLinkSuggestions(query: String, excludeCardId: String) =
        get("listCardLinkSuggestions", "/v1/cards/link-suggestions", listOf("q" to query, "exclude" to excludeCardId)) {
            decode(V1Items.serializer(LinkedCard.serializer()), it).items
        }

    fun getCardSimilarSummary(id: String) = get("getCardSimilarSummary", "/v1/cards/$id/similar-summary") { decode(SimilarAnchor.serializer(), it) }

    /** Whether an empty library view (`all`, `favorites`, `archive`, `trash`) or folder hides cards. */
    fun getHiddenCards(view: String?, folderId: String?) = get(
        "getHiddenCards",
        "/v1/cards/hidden",
        listOfNotNull(view?.let { "view" to it }, folderId?.let { "folder" to it }),
    ) { (it as JsonObject).boolean("hidden") }

    fun getTrashCount() = get("getTrashCount", "/v1/trash/count") { decode(TrashCount.serializer(), it) }

    fun emptyTrash() = V1Call(V1Request("emptyTrash", "DELETE", "/v1/trash")) { decode(TrashCount.serializer(), it) }

    /** Where to `PUT` a file, and the `fileKey` that makes it a card. */
    fun createUpload(fileName: String, fileSize: Long, mimeType: String, client: String) = V1Call(
        V1Request(
            "createUpload",
            "POST",
            "/v1/uploads",
            body = buildJsonObject {
                put("fileName", fileName)
                put("fileSize", fileSize)
                put("mimeType", mimeType)
            },
            client = client,
        ),
    ) { decode(V1Upload.serializer(), it) }

    // Folders

    fun listFolders() = get("listFolders", "/v1/folders") { decode(V1Items.serializer(V1Folder.serializer()), it).items.map(V1Folder::toFolder) }

    fun getFolder(id: String) = get("getFolder", "/v1/folders/$id") { decode(V1Folder.serializer(), it).toFolder() }

    fun createFolder(body: JsonObject) = folderWrite("createFolder", "POST", "/v1/folders", body)

    fun updateFolder(id: String, body: JsonObject) = folderWrite("updateFolder", "PATCH", "/v1/folders/$id", body)

    fun deleteFolder(id: String) = unit("deleteFolder", "DELETE", "/v1/folders/$id")

    fun restoreFolder(id: String) = folderWrite("restoreFolder", "POST", "/v1/folders/$id/restore", null)

    fun setCardFolders(cardId: String, folderIds: List<String>) =
        unit("setCardFolders", "PUT", "/v1/cards/$cardId/folders", buildJsonObject { put("folderIds", strings(folderIds)) })

    // Tags

    /** Every tag with its count; null until Teak has counted them once. */
    fun getTagSummary() = get("getTagSummary", "/v1/tags/summary") { decode(V1TagSummary.serializer(), it).summary }

    fun requestTagSummary() = unit("requestTagSummary", "POST", "/v1/tags/summary")

    /** Starts renaming, merging or deleting a tag on every card. */
    fun startTagOperation(kind: TagOperationKind, from: String, to: String?): V1Call<TagOperation> {
        val (operation, body) = when (kind) {
            TagOperationKind.Rename -> "renameTag" to buildJsonObject { put("from", from); put("to", to.orEmpty()) }
            TagOperationKind.Merge -> "mergeTags" to buildJsonObject { put("from", from); put("into", to.orEmpty()) }
            TagOperationKind.Delete -> "deleteTag" to buildJsonObject { put("tag", from) }
        }
        return V1Call(V1Request(operation, "POST", "/v1/tags/${kind.wireName}", body = body)) { decode(V1TagOperation.serializer(), it).toTagOperation() }
    }

    fun getTagOperation(id: String) = get("getTagOperation", "/v1/tags/operations/$id") { decode(V1TagOperation.serializer(), it).toTagOperation() }

    // Account

    fun getMe() = get("getMe", "/v1/me") { decode(V1MeEnvelope.serializer(), it).data }

    /** Sign-in settings and the oldest app versions Teak serves; needs no sign-in. */
    fun getAuthConfig() = get("getAuthConfig", "/v1/auth/config") { decode(AuthMode.serializer(), it) }

    fun updateMe(locale: String) = unit("updateMe", "PATCH", "/v1/me", buildJsonObject { put("locale", locale) })

    fun deleteMe() = unit("deleteMe", "DELETE", "/v1/me")

    fun revokeSession(sessionId: String) = unit("revokeSession", "DELETE", "/v1/sessions/$sessionId")

    private fun <T> get(operation: String, path: String, query: List<Pair<String, String>> = emptyList(), decode: (JsonElement) -> T) =
        V1Call(V1Request(operation, "GET", path, query), decode)

    private fun unit(operation: String, method: String, path: String, body: JsonObject? = null, query: List<Pair<String, String>> = emptyList()) =
        V1Call(V1Request(operation, method, path, query, body)) { }

    private fun folderWrite(operation: String, method: String, path: String, body: JsonObject?) =
        V1Call(V1Request(operation, method, path, body = body)) { decode(V1Folder.serializer(), it).toFolder() }

    private fun strings(values: List<String>) = JsonArray(values.map(::JsonPrimitive))

    private fun <T> decode(strategy: DeserializationStrategy<T>, value: JsonElement): T = teakJson.decodeFromJsonElement(strategy, value)

    private fun JsonObject.boolean(key: String) = (get(key) as? JsonPrimitive)?.content == "true"
}

fun <T> TeakApi.subscribe(call: V1Call<T>): Flow<Result<T>> =
    subscribe(call.request).map { result -> result.mapCatching(call.decode) }

suspend fun <T> TeakApi.send(call: V1Call<T>): T = call.decode(write(call.request))

/** A read whose `404` means there's nothing: the card or folder is gone, or isn't the account's. */
fun <T : Any> Flow<Result<T>>.notFoundAsNull(): Flow<Result<T?>> = map { result ->
    result.fold({ Result.success(it) }, { error -> if ((error as? TeakException)?.isNotFound == true) Result.success(null) else Result.failure(error) })
}

/** `/v1/me`'s account, as the app shows it. */
val V1Me.currentUser: CurrentUser
    get() = CurrentUser(id = id, email = email, name = name, hasPremium = plan == "pro", cardCount = cardCount, canCreateCard = canCreateCard)
