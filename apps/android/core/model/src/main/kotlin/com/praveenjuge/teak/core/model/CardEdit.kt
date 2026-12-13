package com.praveenjuge.teak.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
sealed interface CardFieldChange {
    @Serializable @SerialName("content")
    data class Content(val value: String) : CardFieldChange

    @Serializable @SerialName("notes")
    data class Notes(val value: String?) : CardFieldChange

    @Serializable @SerialName("tags")
    data class Tags(val value: List<String>) : CardFieldChange

    @Serializable @SerialName("removeAiTag")
    data class RemoveAiTag(val tag: String) : CardFieldChange

    @Serializable @SerialName("metadataTitle")
    data class MetadataTitle(val value: String) : CardFieldChange

    @Serializable @SerialName("url")
    data class Url(val value: String) : CardFieldChange

    @Serializable @SerialName("addColor")
    data class AddColor(val hex: String) : CardFieldChange

    @Serializable @SerialName("removeColor")
    data class RemoveColor(val hex: String) : CardFieldChange

    @Serializable @SerialName("favorite")
    data class Favorite(val value: Boolean) : CardFieldChange

    @Serializable @SerialName("archive")
    data class Archive(val value: Boolean) : CardFieldChange

    @Serializable @SerialName("done")
    data class Done(val value: Boolean) : CardFieldChange

    @Serializable @SerialName("moveToTrash")
    data object MoveToTrash : CardFieldChange

    @Serializable @SerialName("restore")
    data object Restore : CardFieldChange
}

data class CardEditDraft(
    val editableContent: String?,
    val notes: String,
    val tags: List<String>,
    val aiTags: List<String>,
)

data class CardEditProblem(val title: UiText, val message: UiText)

object CardEdit {
    /** Trimmed, lowercased and without leading `#`s, as the server keeps a new tag. */
    fun normalizeTag(value: String): String = value.trim().trimStart { it == '#' || it.isWhitespace() }.lowercase()

    fun validationError(card: Card, draft: CardEditDraft?): CardEditProblem? =
        if (card.type == CardType.Quote && draft?.editableContent.isNullOrBlank()) {
            CardEditProblem(UiText.of("native.card.edit.quoteEmptyTitle"), UiText.of("native.card.edit.quoteEmptyMessage"))
        } else {
            null
        }

    fun canEditContent(type: CardType): Boolean = type == CardType.Text || type == CardType.Quote

    fun draftFor(card: Card): CardEditDraft = CardEditDraft(
        editableContent = if (canEditContent(card.type)) card.content else null,
        notes = card.notes.orEmpty(),
        tags = card.tags.orEmpty(),
        aiTags = card.aiTags.orEmpty(),
    )

    fun rebased(draft: CardEditDraft, previous: Card, card: Card): CardEditDraft {
        val base = draftFor(previous)
        val latest = draftFor(card)
        val known = previous.aiTags.orEmpty().toSet()
        val arrived = card.aiTags.orEmpty().filter { it !in known && it !in draft.aiTags }
        return draft.copy(
            editableContent = if (draft.editableContent == base.editableContent) latest.editableContent else draft.editableContent,
            notes = if (draft.notes == base.notes) latest.notes else draft.notes,
            tags = if (draft.tags == base.tags) latest.tags else draft.tags,
            aiTags = draft.aiTags + arrived,
        )
    }

    fun changes(card: Card, draft: CardEditDraft): List<CardFieldChange> = buildList {
        if (draft.editableContent != null && draft.editableContent != card.content) {
            add(CardFieldChange.Content(draft.editableContent))
        }
        val notes = draft.notes.trim()
        if (notes != card.notes.orEmpty().trim()) {
            add(CardFieldChange.Notes(notes.ifEmpty { null }))
        }
        if (draft.tags != card.tags.orEmpty()) {
            add(CardFieldChange.Tags(draft.tags))
        }
        for (tag in card.aiTags.orEmpty()) {
            if (tag !in draft.aiTags) add(CardFieldChange.RemoveAiTag(tag))
        }
    }

    fun suggestedTags(card: Card): List<String> {
        val own = card.tags.orEmpty().map(Tags::key).toSet()
        return card.aiTags.orEmpty().filter { tag -> Tags.key(tag).let { it.isNotEmpty() && it !in own } }
    }

    fun keeping(aiTag: String, tags: List<String>): CardFieldChange.Tags? {
        val key = Tags.key(aiTag)
        if (key.isEmpty() || tags.any { Tags.key(it) == key }) return null
        return CardFieldChange.Tags(tags + aiTag)
    }

    fun titleChange(input: String, current: String): CardFieldChange.MetadataTitle? {
        val title = input.trim()
        if (title.isEmpty() || title == current.trim()) return null
        return CardFieldChange.MetadataTitle(title)
    }
}

object LinkEdit {
    private val link = Regex("""https?://([^/?#\s@]+@)?[^/?#\s:@]+(:\d*)?([/?#]\S*)?""", RegexOption.IGNORE_CASE)

    val invalidMessage: UiText get() = UiText.of("native.card.editLink.invalid")

    fun validationError(input: String): UiText? = if (link.matches(input.trim())) null else invalidMessage

    fun change(input: String, current: String?): CardFieldChange.Url? {
        val address = input.trim()
        if (validationError(address) != null || address == current) return null
        return CardFieldChange.Url(address)
    }
}

object EmptyTrash {
    fun message(count: Int, more: Boolean): UiText =
        if (more) UiText.of("native.trash.emptyMessageMore", count = count) else UiText.of("native.trash.emptyMessage", count = count)

    fun done(trash: TrashCount): UiText = when {
        trash.cardCount <= 0 -> UiText.of("native.trash.alreadyEmpty")
        trash.more -> UiText.of("native.trash.emptyingMore", count = trash.cardCount)
        else -> UiText.of("native.trash.emptying", count = trash.cardCount)
    }

    fun failure(code: String?, serverText: UiText?): UiText = when {
        code == "RATE_LIMITED" -> UiText.of("native.trash.rateLimited")
        else -> serverText ?: UiText.of("native.trash.emptyFailed")
    }
}
