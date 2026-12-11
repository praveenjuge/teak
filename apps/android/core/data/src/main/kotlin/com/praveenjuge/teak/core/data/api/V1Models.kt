package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.AuthMode
import com.praveenjuge.teak.core.model.BulkResult
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardColor
import com.praveenjuge.teak.core.model.CardLinkTarget
import com.praveenjuge.teak.core.model.CardMetadata
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardSummaryPage
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.CurrentUser
import com.praveenjuge.teak.core.model.FileMetadata
import com.praveenjuge.teak.core.model.FilePreviewFacts
import com.praveenjuge.teak.core.model.Folder
import com.praveenjuge.teak.core.model.FolderKind
import com.praveenjuge.teak.core.model.HighlightMatch
import com.praveenjuge.teak.core.model.ImageExif
import com.praveenjuge.teak.core.model.LinkCategory
import com.praveenjuge.teak.core.model.LinkFact
import com.praveenjuge.teak.core.model.LinkPreview
import com.praveenjuge.teak.core.model.LinkPreviewMedia
import com.praveenjuge.teak.core.model.LinkPrice
import com.praveenjuge.teak.core.model.LinkedCard
import com.praveenjuge.teak.core.model.TagCount
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagOperationKind
import com.praveenjuge.teak.core.model.TagOperationStatus
import com.praveenjuge.teak.core.model.TagSummary
import com.praveenjuge.teak.core.model.TrashCount
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

// How each `/v1` answer, read into its generated model (`V1Wire`, from the Effect Schemas in packages/api), becomes
// one of the app's own models. A list's card carries the fields `include=metadata,processing` adds; the rest stay null.

/** The app's card type, or null for one this version doesn't know yet. */
internal fun cardType(wire: String): CardType? = CardType.fromWire(wire)

internal fun V1Wire.CardListItem.toSummary(): CardSummary? = CardSummary(
    id = id,
    creationTime = createdAt,
    type = cardType(type) ?: return null,
    title = title,
    previewText = previewText,
    url = url,
    fileName = fileName,
    isFavorited = isFavorited,
    colors = colors?.map { it.hex },
    aspectRatio = aspectRatio,
    thumbnailUrl = thumbnailUrl,
    compactUrl = compactUrl,
    placeholderUrl = placeholderUrl,
    screenshotUrl = screenshotUrl,
    linkPreviewImageUrl = linkPreviewImageUrl,
    isArchived = isArchived,
    completedAt = completedAt,
    linkCategory = linkCategory,
    linkPrice = linkPrice?.toLinkPrice(),
    isPinned = isPinned,
    highlightMatch = highlightMatch?.let {
        HighlightMatch(part = it.field.value, highlightId = it.highlightId, text = it.text, matchStart = it.matchStart.toInt(), matchEnd = it.matchEnd.toInt())
    },
)

/** A page of cards; a card of a type this version doesn't know yet is left out. */
internal fun V1Wire.CardsPageResponse.toSummaryPage() = CardSummaryPage(
    items.mapNotNull { it.toSummary() },
    isDone = !pageInfo.hasMore,
    continueCursor = pageInfo.nextCursor,
    similarity = similarity?.value,
)

internal fun V1Wire.Card.toCard() = Card(
    id = id,
    creationTime = createdAt,
    type = requireNotNull(cardType(type)) { "A $type card needs a newer version of Teak" },
    content = content,
    url = url,
    notes = notes,
    tags = tags,
    aiTags = aiTags,
    aiSummary = aiSummary,
    aiTranscript = aiTranscript,
    metadataTitle = metadataTitle,
    metadataTitleEdited = metadataTitleEdited,
    metadataDescription = metadataDescription,
    isFavorited = isFavorited,
    isDeleted = isDeleted,
    createdAt = createdAt,
    updatedAt = updatedAt,
    colors = colors?.map { CardColor(it.hex, it.name) },
    fileMetadata = fileMetadata(),
    metadata = metadata(),
    fileUrl = fileUrl,
    detailUrl = detailUrl,
    thumbnailUrl = thumbnailUrl,
    compactUrl = compactUrl,
    placeholderUrl = placeholderUrl,
    screenshotUrl = screenshotUrl,
    linkPreviewImageUrl = linkPreviewImageUrl,
    linkPreviewMedia = linkPreviewMedia
        ?.filter { it.type != V1Wire.LinkPreviewMediaType.Unknown }
        ?.map { LinkPreviewMedia(it.type.value, it.url, it.width, it.height, it.posterUrl) },
    isArchived = isArchived,
    completedAt = completedAt,
    isHidden = isHidden,
    sourceUrl = sourceUrl,
    sourceTitle = sourceTitle,
    folderIds = folderIds,
    readingMinutes = article?.readingMinutes?.toInt(),
)

private fun V1Wire.Card.fileMetadata(): FileMetadata? {
    val facts = FileMetadata(
        fileSize = fileSize,
        fileName = fileName,
        mimeType = mimeType,
        extension = fileExtension,
        kind = fileKind,
        language = fileLanguage,
        duration = fileDuration,
        width = fileWidth,
        height = fileHeight,
        preview = filePreview?.let(::filePreviewFacts),
        exif = imageExif?.let {
            ImageExif(it.exposureTime, it.fNumber, it.focalLength, it.iso, it.latitude, it.longitude, it.make, it.model, it.takenAtClock, it.takenAtOffset)
        },
    )
    return facts.takeUnless { it == FileMetadata() }
}

/** `filePreview` is an open object; the app reads the counts it shows. */
private fun filePreviewFacts(json: JsonElement): FilePreviewFacts? =
    runCatching { teakJson.decodeFromJsonElement(FilePreviewFacts.serializer(), json) }.getOrNull()

private fun V1Wire.Card.metadata(): CardMetadata? {
    // `/v1` gives a link preview's fields only once it was read, which the app calls a successful preview.
    val preview = LinkPreview(
        title = linkPreviewTitle,
        description = linkPreviewDescription,
        faviconUrl = linkFaviconUrl,
        siteName = linkSiteName,
        author = linkAuthor,
        publisher = linkPublisher,
        publishedAt = linkPublishedAt,
    ).takeUnless { it == LinkPreview() }?.copy(status = "success", url = url)
    val facts = linkFacts?.map { LinkFact(it.label, it.value) }?.takeIf { it.isNotEmpty() }
    val category = LinkCategory(linkCategory, facts, linkPrice?.toLinkPrice()).takeUnless { it == LinkCategory() }
    return if (preview == null && category == null) null else CardMetadata(preview, category)
}

private fun V1Wire.LinkPrice.toLinkPrice() = LinkPrice(amount, currency)

internal fun V1Wire.Folder.toFolder() = Folder(
    id = id,
    name = name,
    kind = if (kind == V1Wire.FolderKind.Smart) FolderKind.Smart else FolderKind.Manual,
    color = color?.value?.takeIf { it.isNotEmpty() },
    query = query,
    activeCardCount = cardCount ?: 0.0,
    createdAt = createdAt,
    updatedAt = updatedAt,
)

internal fun V1Wire.TagOperation.toTagOperation() =
    TagOperation(id, kind.toKind(), from, to, status.toStatus(), total, processed, changed, error)

internal fun V1Wire.TagOperationStarted.toTagOperation() =
    TagOperation(operationId, kind.toKind(), from, to, status.toStatus(), total, processed, changed, error)

private fun V1Wire.TagOperationKind.toKind() = when (this) {
    V1Wire.TagOperationKind.Merge -> TagOperationKind.Merge
    V1Wire.TagOperationKind.Delete -> TagOperationKind.Delete
    else -> TagOperationKind.Rename
}

/** A status this version doesn't know yet reads as still running, so the app keeps following it. */
private fun V1Wire.TagOperationStatus.toStatus() = when (this) {
    V1Wire.TagOperationStatus.Completed -> TagOperationStatus.Completed
    V1Wire.TagOperationStatus.Failed -> TagOperationStatus.Failed
    else -> TagOperationStatus.Running
}

internal fun V1Wire.GetTagSummaryAnswer.Summary.toTagSummary() =
    TagSummary(items.map { TagCount(it.name, it.count.toDouble()) }, isComplete, computedAt)

internal fun V1Wire.TagsResponse.toTagSummary() =
    TagSummary(items.map { TagCount(it.name, it.count) }, isComplete)

internal fun V1Wire.BulkCardsResponse.toBulkResult() = BulkResult(
    updatedIds = results.mapNotNull { result ->
        val item = result as? JsonObject ?: return@mapNotNull null
        item.stringOrNull("cardId").takeIf { item.stringOrNull("status") == "success" }
    },
    failedIds = failedIds,
)

internal fun V1Wire.FolderCardsResult.toBulkResult() = BulkResult(updatedIds, failedIds)

internal fun V1Wire.GetTrashCountAnswer.toTrashCount() = TrashCount(count.toDouble(), more)

internal fun V1Wire.EmptyTrashAnswer.toTrashCount() = TrashCount(count.toDouble(), more)

internal fun V1Wire.ListCardLinkTargetsAnswer.Item.toTarget() = CardLinkTarget(id, missing, title, type?.value?.let(::cardType))

internal fun linkedCard(id: String, title: String?, type: String) = cardType(type)?.let { LinkedCard(id, title.orEmpty(), it) }

internal fun V1Wire.GetAuthConfigAnswer.toAuthMode() =
    AuthMode(primary, signupsDisabled, authKitClientId, AuthMode.MinimumAppVersions(minimumAppVersions.android))

/** `/v1/me`'s account, as the app shows it. */
val V1Wire.GetMeAnswer.Data.currentUser: CurrentUser
    get() = CurrentUser(
        id = id,
        email = email,
        name = name,
        hasPremium = plan == V1Wire.GetMeAnswer.Data.Plan.Pro,
        cardCount = cardCount ?: 0.0,
        canCreateCard = canCreateCard ?: true,
    )

private fun JsonObject.stringOrNull(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
