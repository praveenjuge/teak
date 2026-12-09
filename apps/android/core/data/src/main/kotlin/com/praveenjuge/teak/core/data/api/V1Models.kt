package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.BulkResult
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardColor
import com.praveenjuge.teak.core.model.CardMetadata
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardSummaryPage
import com.praveenjuge.teak.core.model.CardType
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
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagOperationKind
import com.praveenjuge.teak.core.model.TagOperationStatus
import com.praveenjuge.teak.core.model.TagSummary
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

// The `/v1` answers the app reads, as `packages/shared/publicApiOpenApi` describes them, and how each becomes one of
// the app's models. A list's card carries the fields `include=metadata,processing` adds; the rest stay null.

@Serializable
internal data class V1Card(
    val id: String,
    val type: CardType,
    val title: String? = null,
    val previewText: String? = null,
    val aspectRatio: Double? = null,
    val content: String = "",
    val url: String? = null,
    val notes: String? = null,
    val tags: List<String>? = null,
    val aiTags: List<String>? = null,
    val aiSummary: String? = null,
    val aiTranscript: String? = null,
    val metadataTitle: String? = null,
    val metadataTitleEdited: Boolean? = null,
    val metadataDescription: String? = null,
    val isFavorited: Boolean? = null,
    val isDeleted: Boolean? = null,
    val isArchived: Boolean? = null,
    val isHidden: Boolean? = null,
    val completedAt: Double? = null,
    val createdAt: Double = 0.0,
    val updatedAt: Double = createdAt,
    val colors: List<CardColor>? = null,
    val fileName: String? = null,
    val fileSize: Double? = null,
    val mimeType: String? = null,
    val fileExtension: String? = null,
    val fileKind: String? = null,
    val fileLanguage: String? = null,
    val fileWidth: Double? = null,
    val fileHeight: Double? = null,
    val fileDuration: Double? = null,
    val filePreview: FilePreviewFacts? = null,
    val imageExif: ImageExif? = null,
    val linkPreviewTitle: String? = null,
    val linkPreviewDescription: String? = null,
    val linkFaviconUrl: String? = null,
    val linkSiteName: String? = null,
    val linkAuthor: String? = null,
    val linkPublisher: String? = null,
    val linkPublishedAt: String? = null,
    val linkCategory: String? = null,
    val linkFacts: List<LinkFact>? = null,
    val linkPrice: LinkPrice? = null,
    val fileUrl: String? = null,
    val detailUrl: String? = null,
    val thumbnailUrl: String? = null,
    val compactUrl: String? = null,
    val placeholderUrl: String? = null,
    val screenshotUrl: String? = null,
    val linkPreviewImageUrl: String? = null,
    val linkPreviewMedia: List<LinkPreviewMedia>? = null,
    val sourceUrl: String? = null,
    val sourceTitle: String? = null,
    val folderIds: List<String>? = null,
    val isPinned: Boolean? = null,
    val highlightMatch: HighlightMatch? = null,
    val article: V1Article? = null,
) {
    fun toCard() = Card(
        id = id,
        creationTime = createdAt,
        type = type,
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
        colors = colors,
        fileMetadata = fileMetadata(),
        metadata = metadata(),
        fileUrl = fileUrl,
        detailUrl = detailUrl,
        thumbnailUrl = thumbnailUrl,
        compactUrl = compactUrl,
        placeholderUrl = placeholderUrl,
        screenshotUrl = screenshotUrl,
        linkPreviewImageUrl = linkPreviewImageUrl,
        linkPreviewMedia = linkPreviewMedia,
        isArchived = isArchived,
        completedAt = completedAt,
        isHidden = isHidden,
        sourceUrl = sourceUrl,
        sourceTitle = sourceTitle,
        folderIds = folderIds,
        readingMinutes = article?.readingMinutes?.toInt(),
    )

    fun toSummary() = CardSummary(
        id = id,
        creationTime = createdAt,
        type = type,
        title = title ?: metadataTitle ?: fileName ?: "",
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
        linkPrice = linkPrice,
        isPinned = isPinned,
        highlightMatch = highlightMatch,
    )

    private fun fileMetadata(): FileMetadata? {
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
            preview = filePreview,
            exif = imageExif,
        )
        return facts.takeUnless { it == FileMetadata() }
    }

    private fun metadata(): CardMetadata? {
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
        val category = LinkCategory(linkCategory, linkFacts?.takeIf { it.isNotEmpty() }, linkPrice).takeUnless { it == LinkCategory() }
        return if (preview == null && category == null) null else CardMetadata(preview, category)
    }
}

/** A link's article, of which the app reads only its length. */
@Serializable
internal data class V1Article(val readingMinutes: Double? = null)

@Serializable
internal data class V1PageInfo(val hasMore: Boolean = false, val nextCursor: String? = null)

@Serializable
internal data class V1CardPage(
    val items: List<V1Card> = emptyList(),
    val pageInfo: V1PageInfo = V1PageInfo(),
    val similarity: String? = null,
) {
    fun toSummaryPage() =
        CardSummaryPage(items.map(V1Card::toSummary), isDone = !pageInfo.hasMore, continueCursor = pageInfo.nextCursor, similarity = similarity)
}

@Serializable
internal data class V1Items<T>(val items: List<T> = emptyList())

@Serializable
internal data class V1Backlinks(val items: List<LinkedCard> = emptyList(), val hasMore: Boolean = false)

@Serializable
internal data class V1BulkResult(val results: List<JsonObject> = emptyList(), val failedIds: List<String> = emptyList()) {
    fun toBulkResult() = BulkResult(
        updatedIds = results.filter { it.string("status") == "success" }.mapNotNull { it.string("cardId") },
        failedIds = failedIds,
    )
}

@Serializable
data class V1Upload(val fileKey: String, val uploadUrl: String)

@Serializable
internal data class V1Folder(
    val id: String,
    val name: String,
    val kind: FolderKind = FolderKind.Manual,
    val color: String? = null,
    val query: String? = null,
    val cardCount: Double? = null,
    val createdAt: Double = 0.0,
    val updatedAt: Double = 0.0,
) {
    fun toFolder() = Folder(id, name, kind, color, query, cardCount ?: 0.0, createdAt, updatedAt)
}

@Serializable
internal data class V1TagSummary(val summary: TagSummary? = null)

@Serializable
internal data class V1TagOperation(
    val id: String? = null,
    val operationId: String? = null,
    val kind: TagOperationKind,
    val from: String,
    val to: String? = null,
    val status: TagOperationStatus,
    val total: Double = 0.0,
    val processed: Double = 0.0,
    val changed: Double = 0.0,
    val error: String? = null,
) {
    fun toTagOperation() = TagOperation(operationId ?: id.orEmpty(), kind, from, to, status, total, processed, changed, error)
}

@Serializable
data class V1Me(
    val id: String,
    val email: String,
    val name: String? = null,
    val cardCount: Double = 0.0,
    val canCreateCard: Boolean = true,
    val plan: String = "free",
    val locale: String? = null,
)

@Serializable
internal data class V1MeEnvelope(val data: V1Me)
