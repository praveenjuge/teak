package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable

/**
 * The word lists the backend serves (`clientLists` in packages/shared/service/clientLists.ts), so changing one needs a
 * deploy and no Play Store release. The copy built into the app stands in until one has been read, and whenever what
 * was served can't be. Apple's `ServedLists` is the same port, with the file types Android leaves to the backend.
 */
@Serializable
data class ServedLists(
    val cardTypeLabels: Map<String, String>,
    val cardTypeAliases: Map<String, String>,
    val linkCategoryDoneVerbs: Map<String, String>,
    val visualStyleAliases: Map<String, String>,
    val colorHueAliases: Map<String, String>,
    val searchIsWords: Map<String, List<String>>,
    val genericMimeTypes: List<String>,
) {
    companion object {
        val builtIn = ServedLists(
            cardTypeLabels = CARD_TYPE_LABELS,
            cardTypeAliases = CARD_TYPE_ALIASES,
            linkCategoryDoneVerbs = LINK_CATEGORY_DONE_VERBS,
            visualStyleAliases = VISUAL_STYLE_ALIASES,
            colorHueAliases = COLOR_HUE_ALIASES,
            searchIsWords = SEARCH_IS_WORDS,
            genericMimeTypes = GENERIC_MIME_TYPES,
        )

        @Volatile
        var current: ServedLists = builtIn
            private set

        fun use(lists: ServedLists) {
            current = lists
        }
    }
}
