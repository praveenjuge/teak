package com.praveenjuge.teak.core.model

import org.junit.After
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ServedListsTest {
    @After
    fun tearDown() = ServedLists.use(ServedLists.builtIn)

    @Test
    fun `search, link and upload words come from the lists in use`() {
        assertEquals(emptyList(), SearchQuery.parse("type:zine").qualifiers)
        ServedLists.use(
            ServedLists.builtIn.copy(
                cardTypeAliases = mapOf("zine" to "document"),
                linkCategoryDoneVerbs = mapOf("zine" to "read"),
                visualStyleAliases = mapOf("zine" to "retro"),
                colorHueAliases = mapOf("scarlet" to "red"),
                searchIsWords = mapOf("fav" to listOf("loved")),
                genericMimeTypes = listOf("application/x-zine"),
            ),
        )
        assertEquals(listOf<SearchQualifier>(SearchQualifier.Type(CardType.Document)), SearchQuery.parse("type:zine").qualifiers)
        assertEquals(1, SearchQuery.parse("is:loved").qualifiers.size)
        assertEquals("read", LinkState.doneVerb("zine"))
        assertEquals("retro", SearchFacets.style("zine"))
        assertEquals("red", SearchFacets.hue("scarlet"))
        assertTrue(UploadFiles.isGenericMimeType("application/x-zine"))
        assertEquals(listOf("type:document"), SearchSuggestions.build("type:zin").map { it.insert })
    }

    @Test
    fun `an alias to a type this version doesn't know is no filter`() {
        ServedLists.use(ServedLists.builtIn.copy(cardTypeAliases = mapOf("zine" to "hologram")))
        assertEquals(emptyList(), SearchQuery.parse("type:zine").qualifiers)
    }
}
