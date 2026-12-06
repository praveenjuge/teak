package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.AccountPreferences
import com.praveenjuge.teak.core.model.AuthMode
import com.praveenjuge.teak.core.model.BulkResult
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardBacklinks
import com.praveenjuge.teak.core.model.CardLinkTarget
import com.praveenjuge.teak.core.model.LinkedCard
import com.praveenjuge.teak.core.model.CardSummaryPage
import com.praveenjuge.teak.core.model.CurrentUser
import com.praveenjuge.teak.core.model.Folder
import com.praveenjuge.teak.core.model.SimilarAnchor
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagSummary
import com.praveenjuge.teak.core.model.TrashCount
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

class AppFunction<T>(val name: String, val result: KSerializer<T>)

object AppFunctions {
    val searchCardSummaries = AppFunction("cards:searchMobileCardSummariesPaginated", CardSummaryPage.serializer())
    val getCard = AppFunction("cards:getCard", Card.serializer().nullable)
    val createCard = AppFunction("cards:createCard", String.serializer())
    val updateCardField = AppFunction("cards:updateCardField", JsonElement.serializer())
    val bulkUpdateCards = AppFunction("cards:bulkUpdateCards", BulkResult.serializer())
    val reprocessCard = AppFunction("cards:reprocessCard", JsonObject.serializer())
    val getCardLinkTargets = AppFunction("cards:getCardLinkTargets", ListSerializer(CardLinkTarget.serializer()))
    val getCardBacklinks = AppFunction("cards:getCardBacklinks", CardBacklinks.serializer())
    val searchCardLinkSuggestions = AppFunction("cards:searchCardLinkSuggestions", ListSerializer(LinkedCard.serializer()))
    val similarAnchorSummary = AppFunction("cards:similarAnchorSummary", SimilarAnchor.serializer())
    val viewHasHiddenCards = AppFunction("cards:viewHasHiddenCards", Boolean.serializer())
    val requestSemanticResults = AppFunction("search/semanticActions:requestSemanticResults", JsonObject.serializer())
    val permanentDeleteCard = AppFunction("cards:permanentDeleteCard", JsonElement.serializer())
    val emptyTrash = AppFunction("cards:emptyTrash", TrashCount.serializer())
    val trashCount = AppFunction("cards:trashCount", TrashCount.serializer())
    val uploadAndCreateCard = AppFunction("cards:uploadAndCreateCard", JsonObject.serializer())
    val finalizeUploadedCard = AppFunction("cards:finalizeUploadedCard", JsonObject.serializer())
    val listFolders = AppFunction("folders:listFolders", ListSerializer(Folder.serializer()))
    val getFolder = AppFunction("folders:getFolder", Folder.serializer().nullable)
    val createFolder = AppFunction("folders:createFolder", Folder.serializer())
    val updateFolder = AppFunction("folders:updateFolder", Folder.serializer())
    val deleteFolder = AppFunction("folders:deleteFolder", String.serializer())
    val restoreFolder = AppFunction("folders:restoreFolder", Folder.serializer())
    val setCardFolders = AppFunction("folders:setCardFolders", ListSerializer(String.serializer()))
    val listTagSummary = AppFunction("tags:listTagSummary", TagSummary.serializer().nullable)
    val requestTagSummary = AppFunction("tags:requestTagSummary", JsonElement.serializer())
    val startTagOperation = AppFunction("tags:startTagOperation", TagOperation.serializer())
    val getTagOperation = AppFunction("tags:getTagOperation", TagOperation.serializer().nullable)
    val getCurrentUser = AppFunction("auth:getCurrentUser", CurrentUser.serializer().nullable)
    val getAuthMode = AppFunction("auth:getAuthMode", AuthMode.serializer())
    val ensureUser = AppFunction("workosBootstrap:ensureUser", JsonObject.serializer())
    val ensureUserWithSignup = AppFunction("workosBootstrap:ensureUserWithSignup", JsonObject.serializer())
    val revokeAuthkitSession = AppFunction("securitySessions:revokeAuthkitSession", JsonElement.serializer())
    val deleteMyAccount = AppFunction("accountDeletion:deleteMyAccount", JsonElement.serializer())
    val getPreferences = AppFunction("settings/preferences:getPreferences", AccountPreferences.serializer().nullable)
    val setLocale = AppFunction("settings/preferences:setLocale", AccountPreferences.serializer())
}

fun <T> AppApi.subscribe(function: AppFunction<T>, args: Map<String, Any?> = emptyMap()): Flow<Result<T>> =
    subscribe(function.name, args).map { result ->
        result.mapCatching { teakJson.decodeFromJsonElement(function.result, it) }
    }

suspend fun <T> AppApi.mutation(function: AppFunction<T>, args: Map<String, Any?> = emptyMap()): T =
    teakJson.decodeFromJsonElement(function.result, mutation(function.name, args))

suspend fun <T> AppApi.action(function: AppFunction<T>, args: Map<String, Any?> = emptyMap()): T =
    teakJson.decodeFromJsonElement(function.result, action(function.name, args))
