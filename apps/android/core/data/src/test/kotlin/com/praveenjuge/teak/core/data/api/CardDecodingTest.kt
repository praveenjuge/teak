package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.HighlightMatch
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CardDecodingTest {
    @Test
    fun `a card marked done, in a category the app doesn't know, still decodes`() {
        val card = teakJson.decodeFromString<V1Card>(
            """
            {
              "id": "card_1",
              "createdAt": 1782000000000,
              "type": "link",
              "content": "https://example.com/game",
              "url": "https://example.com/game",
              "completedAt": 1782000500000,
              "linkCategory": "a-category-from-the-future",
              "somethingNew": { "nested": true }
            }
            """.trimIndent(),
        ).toCard()

        assertEquals("card_1", card.id)
        assertEquals(1782000500000.0, card.completedAt)
        assertEquals("a-category-from-the-future", card.metadata?.linkCategory?.category)
    }

    @Test
    fun `a listed card brings its pin and the highlight a search matched, and a card its reading time`() {
        val summary = teakJson.decodeFromString<V1Card>(
            """
            {
              "id": "card_1",
              "createdAt": 1782000000000,
              "type": "link",
              "isPinned": true,
              "highlightMatch": { "field": "note", "highlightId": "h1", "text": "…compounding wins", "matchStart": 1, "matchEnd": 12 }
            }
            """.trimIndent(),
        ).toSummary()
        assertEquals(true, summary.pinned)
        assertEquals(HighlightMatch(part = "note", highlightId = "h1", text = "…compounding wins", matchStart = 1, matchEnd = 12), summary.highlightMatch)
        assertEquals(true, summary.highlightMatch?.isNote)

        val card = teakJson.decodeFromString<V1Card>(
            """{ "id": "card_1", "createdAt": 1, "type": "link", "article": { "wordCount": 1890, "readingMinutes": 8 } }""",
        ).toCard()
        assertEquals(8, card.readingMinutes)
        assertNull(teakJson.decodeFromString<V1Card>("""{ "id": "c", "createdAt": 1, "type": "link", "article": null }""").toCard().readingMinutes)
    }
}
