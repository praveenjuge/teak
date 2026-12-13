package com.praveenjuge.teak.core.model

object Tags {
    private val hiddenKeys = HIDDEN_TAG_KEYS.toSet()

    fun key(tag: String): String = tag.trim().lowercase()

    /** A typed name without its leading `#`s, as the server saves a new tag. */
    fun typedName(name: String): String = name.trim().trimStart { it == '#' || it.isWhitespace() }

    fun isHidden(tag: String): Boolean = key(tag) in hiddenKeys

    fun isHiddenList(tags: List<String>?): Boolean = tags.orEmpty().any(::isHidden)

    fun invalidNameText(name: String): UiText? {
        val trimmed = name.trim()
        return when {
            trimmed.isEmpty() -> UiText.of("errors.tags.EMPTY_NAME")
            trimmed.length > MAX_TAG_NAME_LENGTH -> UiText.of("errors.tags.NAME_TOO_LONG", MAX_TAG_NAME_LENGTH.toString())
            else -> null
        }
    }

    fun hiddenHintText(previousTags: List<String>, tag: String): UiText? =
        if (isHidden(tag) && !isHiddenList(previousTags)) UiText.of("native.tags.card.hiddenAdded", key(tag)) else null

    val hiddenCardsHint: UiText get() = UiText.of("native.tags.card.hiddenCards")
}
