package com.praveenjuge.teak.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class CardType {
    @SerialName("text") Text,
    @SerialName("link") Link,
    @SerialName("image") Image,
    @SerialName("video") Video,
    @SerialName("audio") Audio,
    @SerialName("document") Document,
    @SerialName("palette") Palette,
    @SerialName("quote") Quote,
    ;

    val wireName: String get() = name.lowercase()

    companion object {
        fun fromWire(value: String): CardType? = entries.firstOrNull { it.wireName == value }
    }

    val labelText: UiText
        get() = when (this) {
            Text -> UiText.of("cards.types.text")
            Link -> UiText.of("cards.types.link")
            Image -> UiText.of("cards.types.image")
            Video -> UiText.of("cards.types.video")
            Audio -> UiText.of("cards.types.audio")
            Document -> UiText.of("cards.types.document")
            Palette -> UiText.of("cards.types.palette")
            Quote -> UiText.of("cards.types.quote")
        }

    val pluralText: UiText
        get() = when (this) {
            Text -> UiText.of("native.filters.types.text")
            Link -> UiText.of("native.filters.types.link")
            Image -> UiText.of("native.filters.types.image")
            Video -> UiText.of("native.filters.types.video")
            Audio -> UiText.of("native.filters.types.audio")
            Document -> UiText.of("native.filters.types.document")
            Palette -> UiText.of("native.filters.types.palette")
            Quote -> UiText.of("native.filters.types.quote")
        }

    val favoritesText: UiText
        get() = when (this) {
            Text -> UiText.of("native.filters.favoriteTypes.text")
            Link -> UiText.of("native.filters.favoriteTypes.link")
            Image -> UiText.of("native.filters.favoriteTypes.image")
            Video -> UiText.of("native.filters.favoriteTypes.video")
            Audio -> UiText.of("native.filters.favoriteTypes.audio")
            Document -> UiText.of("native.filters.favoriteTypes.document")
            Palette -> UiText.of("native.filters.favoriteTypes.palette")
            Quote -> UiText.of("native.filters.favoriteTypes.quote")
        }

    val showsSummaryColors: Boolean get() = this != Palette
}

@Serializable
data class CardSummary(
    val id: String,
    val creationTime: Double,
    val type: CardType,
    val title: String,
    val previewText: String? = null,
    val url: String? = null,
    val fileName: String? = null,
    val isFavorited: Boolean? = null,
    val colors: List<String>? = null,
    val aspectRatio: Double? = null,
    val thumbnailUrl: String? = null,
    val compactUrl: String? = null,
    val placeholderUrl: String? = null,
    val screenshotUrl: String? = null,
    val linkPreviewImageUrl: String? = null,
    val isArchived: Boolean? = null,
    val completedAt: Double? = null,
    val linkCategory: String? = null,
    val linkPrice: LinkPrice? = null,
    val isPinned: Boolean? = null,
    /** On a search's card, the highlight that matched it. */
    val highlightMatch: HighlightMatch? = null,
) {
    val archived: Boolean get() = isArchived == true
    val isDone: Boolean get() = completedAt != null
    val pinned: Boolean get() = isPinned == true
}

/**
 * The highlight a keyword search matched on a card: an excerpt of its passage ([part] `quote`) or its note, with
 * the matched word at [matchStart] until [matchEnd], as UTF-16 offsets into [text].
 */
@Serializable
data class HighlightMatch(
    @SerialName("field") val part: String,
    val highlightId: String,
    val text: String,
    val matchStart: Int,
    val matchEnd: Int,
) {
    val isNote: Boolean get() = part == "note"
}

@Serializable
data class CardSummaryPage(
    val page: List<CardSummary>,
    val isDone: Boolean,
    val continueCursor: String? = null,
    /** With a `like:` search: `pending` while the card is still being read, `unavailable` when it's gone. */
    val similarity: String? = null,
)

@Serializable
data class CardColor(
    val hex: String,
    val name: String? = null,
)

@Serializable
data class FilePreviewFacts(
    val slideCount: Double? = null,
    val wordCount: Double? = null,
    val archiveFileCount: Double? = null,
    val archiveDirectoryCount: Double? = null,
)

@Serializable
data class FileMetadata(
    val fileSize: Double? = null,
    val fileName: String? = null,
    val mimeType: String? = null,
    val extension: String? = null,
    val kind: String? = null,
    val language: String? = null,
    val duration: Double? = null,
    val width: Double? = null,
    val height: Double? = null,
    val preview: FilePreviewFacts? = null,
    val exif: ImageExif? = null,
)

@Serializable
data class LinkPreview(
    val status: String? = null,
    val url: String? = null,
    val finalUrl: String? = null,
    val title: String? = null,
    val description: String? = null,
    val faviconUrl: String? = null,
    val siteName: String? = null,
    val author: String? = null,
    val publisher: String? = null,
    val publishedAt: String? = null,
)

@Serializable
data class LinkFact(
    val label: String,
    val value: String,
    val icon: String? = null,
)

@Serializable
data class LinkCategory(
    val category: String? = null,
    val facts: List<LinkFact>? = null,
    val price: LinkPrice? = null,
)

@Serializable
data class CardMetadata(
    val linkPreview: LinkPreview? = null,
    val linkCategory: LinkCategory? = null,
)

@Serializable
data class LinkPreviewMedia(
    val type: String,
    val url: String,
    val width: Double? = null,
    val height: Double? = null,
    val posterUrl: String? = null,
)

/**
 * A card as the app shows it, read from `/v1` (`V1Wire.Card`, mapped in `core.data.api.V1Models`). The `_id` and `_creationTime` names are only
 * how cards kept offline are written on this device, so copies saved by earlier versions still read.
 */
@Serializable
data class Card(
    @SerialName("_id") val id: String,
    @SerialName("_creationTime") val creationTime: Double,
    val type: CardType,
    val content: String = "",
    val url: String? = null,
    val notes: String? = null,
    val tags: List<String>? = null,
    val aiTags: List<String>? = null,
    val aiSummary: String? = null,
    val aiTranscript: String? = null,
    val metadataTitle: String? = null,
    /** Someone typed this title, so a refreshed preview keeps it. */
    val metadataTitleEdited: Boolean? = null,
    val metadataDescription: String? = null,
    val isFavorited: Boolean? = null,
    val isDeleted: Boolean? = null,
    val createdAt: Double = creationTime,
    val updatedAt: Double = creationTime,
    val colors: List<CardColor>? = null,
    val fileMetadata: FileMetadata? = null,
    val metadata: CardMetadata? = null,
    val fileUrl: String? = null,
    val detailUrl: String? = null,
    val thumbnailUrl: String? = null,
    val compactUrl: String? = null,
    val placeholderUrl: String? = null,
    val screenshotUrl: String? = null,
    val linkPreviewImageUrl: String? = null,
    val linkPreviewMedia: List<LinkPreviewMedia>? = null,
    val isArchived: Boolean? = null,
    val completedAt: Double? = null,
    val isHidden: Boolean? = null,
    val sourceUrl: String? = null,
    val sourceTitle: String? = null,
    val folderIds: List<String>? = null,
    /** A link's article's minutes to read, once Teak has read the article. */
    val readingMinutes: Int? = null,
) {
    val favorited: Boolean get() = isFavorited == true
    val deleted: Boolean get() = isDeleted == true
    val archived: Boolean get() = isArchived == true
    val isDone: Boolean get() = completedAt != null
    val hidden: Boolean get() = isHidden == true || Tags.isHiddenList(tags)
    val linkCategoryName: String? get() = metadata?.linkCategory?.category
}

/** The account's display preferences: its language, as a BCP 47 code. */
@Serializable
data class AccountPreferences(val locale: String)

@Serializable
data class CurrentUser(
    val id: String,
    val email: String,
    val name: String? = null,
    val hasPremium: Boolean = false,
    val cardCount: Double = 0.0,
    val canCreateCard: Boolean = true,
) {
    /** The plan's name: "Pro" stays as it is. */
    val planText: UiText get() = if (hasPremium) UiText.verbatim("Pro") else UiText.of("native.card.plan.free")

    /** "3 cards", or "3 of 200 cards" on Free. */
    fun usageText(locale: java.util.Locale = java.util.Locale.getDefault()): UiText {
        val count = cardCount.toInt()
        return if (hasPremium) {
            UiText.of("native.common.cardCount", count = count)
        } else {
            UiText.of("native.card.usage", java.text.NumberFormat.getIntegerInstance(locale).format(count), count = FREE_TIER_LIMIT)
        }
    }
}

@Serializable
data class AuthMode(
    val primary: String,
    val signupsDisabled: Boolean,
    val authKitClientId: String? = null,
    val minimumAppVersions: MinimumAppVersions? = null,
) {
    val validClientId: String?
        get() = authKitClientId?.takeIf { primary == "workos" && WORKOS_CLIENT_ID.matches(it) }

    /** True when this app is older than the oldest version the backend serves. */
    fun requiresUpdate(appVersion: String): Boolean =
        minimumAppVersions?.android?.let { AppVersion.isBelow(appVersion, it) } ?: false

    /** The oldest app versions the backend still serves. */
    @Serializable
    data class MinimumAppVersions(val android: String? = null)
}

private val WORKOS_CLIENT_ID = Regex("^client_[A-Za-z0-9]{1,128}$")

enum class ColorHue {
    Red,
    Orange,
    Yellow,
    Green,
    Teal,
    Cyan,
    Blue,
    Purple,
    Pink,
    Brown,
    Neutral,
    ;

    val wireName: String get() = name.lowercase()

    /** The swatch's 0xAARRGGBB color, from the generated `COLOR_HUE_SWATCHES`. */
    val hex: Long get() = parseHexArgb(COLOR_HUE_SWATCHES.getValue(wireName)) ?: error("No swatch for $wireName")

    companion object {
        fun fromWire(value: String): ColorHue? = entries.firstOrNull { it.wireName == value }
    }

    val labelText: UiText
        get() = when (this) {
            Red -> UiText.of("search.colorHues.red")
            Orange -> UiText.of("search.colorHues.orange")
            Yellow -> UiText.of("search.colorHues.yellow")
            Green -> UiText.of("search.colorHues.green")
            Teal -> UiText.of("search.colorHues.teal")
            Cyan -> UiText.of("search.colorHues.cyan")
            Blue -> UiText.of("search.colorHues.blue")
            Purple -> UiText.of("search.colorHues.purple")
            Pink -> UiText.of("search.colorHues.pink")
            Brown -> UiText.of("search.colorHues.brown")
            Neutral -> UiText.of("search.colorHues.neutral")
        }
}
