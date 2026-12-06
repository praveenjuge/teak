package com.praveenjuge.teak.core.data.api

import org.junit.Test
import kotlin.test.assertEquals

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
}
