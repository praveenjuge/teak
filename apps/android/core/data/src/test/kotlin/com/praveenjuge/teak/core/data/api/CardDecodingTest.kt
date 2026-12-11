package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.HighlightMatch
import com.praveenjuge.teak.core.model.V1Wire
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CardDecodingTest {
    /** The fields every `/v1` card has. */
    private fun card(id: String, extra: String) =
        """{ "id": "$id", "appUrl": "https://app.teakvault.com/cards/$id", "createdAt": 1782000000000, "updatedAt": 1782000000000, "title": "", "aiTags": [], "tags": [], "isArchived": false, "isFavorited": false, $extra }"""

    @Test
    fun `a card marked done, in a category the app doesn't know, still decodes`() {
        val card = teakJson.decodeFromString(
            V1Wire.Card.serializer(),
            card(
                "card_1",
                """
                "type": "link",
                "content": "https://example.com/game",
                "url": "https://example.com/game",
                "completedAt": 1782000500000,
                "linkCategory": "a-category-from-the-future",
                "somethingNew": { "nested": true }
                """.trimIndent(),
            ),
        ).toCard()

        assertEquals("card_1", card.id)
        assertEquals(1782000500000.0, card.completedAt)
        assertEquals("a-category-from-the-future", card.metadata?.linkCategory?.category)
    }

    @Test
    fun `a listed card brings its pin and the highlight a search matched, and a card its reading time`() {
        val summary = teakJson.decodeFromString(
            V1Wire.CardListItem.serializer(),
            card(
                "card_1",
                """
                "type": "link",
                "isPinned": true,
                "highlightMatch": { "field": "note", "highlightId": "h1", "text": "…compounding wins", "matchStart": 1, "matchEnd": 12 }
                """.trimIndent(),
            ),
        ).toSummary()!!
        assertEquals(true, summary.pinned)
        assertEquals(HighlightMatch(part = "note", highlightId = "h1", text = "…compounding wins", matchStart = 1, matchEnd = 12), summary.highlightMatch)
        assertEquals(true, summary.highlightMatch?.isNote)

        val card = teakJson.decodeFromString(
            V1Wire.Card.serializer(),
            card("card_1", """"type": "link", "content": "", "article": { "wordCount": 1890, "readingMinutes": 8 }"""),
        ).toCard()
        assertEquals(8, card.readingMinutes)
        assertNull(
            teakJson.decodeFromString(V1Wire.Card.serializer(), card("c", """"type": "link", "content": "", "article": null""")).toCard().readingMinutes,
        )
    }

    @Test
    fun `a listed card of a type the app doesn't know is left out`() {
        val item = teakJson.decodeFromString(V1Wire.CardListItem.serializer(), card("c", """"type": "hologram""""))
        assertNull(item.toSummary())
    }
}
