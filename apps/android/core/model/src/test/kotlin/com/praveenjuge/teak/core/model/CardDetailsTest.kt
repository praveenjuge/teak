package com.praveenjuge.teak.core.model

import org.junit.Test
import java.util.Locale
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Mirrors `apps/web/src/lib/__tests__/linkByline.test.ts` and the web's detail rows. */
class CardDetailsTest {
    @Test
    fun `formats the server's published time as a date in UTC`() {
        assertEquals("Mar 5, 2024", CardDetails.publishedDate("2024-03-05T00:00:00.000Z", Locale.US))
        assertEquals("Mar 6, 2024", CardDetails.publishedDate("2024-03-06T04:30:00.000Z", Locale.US))
        assertEquals("05.03.2024", CardDetails.publishedDate("2024-03-05T00:00:00.000Z", Locale.GERMANY))
        for (value in listOf("not a date", "", null)) assertNull(CardDetails.publishedDate(value, Locale.US), "$value")
    }

    private fun card(type: CardType, sourceUrl: String? = null) =
        Card(id = "c", creationTime = 0.0, type = type, sourceUrl = sourceUrl, sourceTitle = " A page ")

    @Test
    fun `a text card shows the site it came from`() {
        assertEquals(
            CardSource("example.com", "https://www.example.com/a", "A page"),
            CardDetails.source(card(CardType.Text, "https://www.example.com/a")),
        )
        assertNull(CardDetails.source(card(CardType.Text, "javascript:alert(1)")))
        assertNull(CardDetails.source(card(CardType.Link, "https://example.com")))
    }

    @Test
    fun `product links show their price and photos their camera`() {
        val product = card(CardType.Link).copy(
            metadata = CardMetadata(
                linkPreview = LinkPreview(publishedAt = "2024-03-05T00:00:00.000Z"),
                linkCategory = LinkCategory(category = "product", price = LinkPrice(24.99, "USD")),
            ),
        )
        assertEquals(listOf(UiText.of("native.details.price"), UiText.of("native.details.published")), CardDetails.extraRows(product).map { it.label })
        val photo = card(CardType.Image).copy(fileMetadata = FileMetadata(exif = ImageExif(iso = 100.0)))
        assertEquals(listOf(DetailRow(UiText.of("native.details.iso"), "100")), CardDetails.extraRows(photo))
    }

    @Test
    fun `an article link lists its reading time, and other cards don't`() {
        val article = card(CardType.Link).copy(readingMinutes = 8)
        assertEquals(
            listOf(DetailRow(UiText.of("native.details.readingTime"), UiText.of("native.details.readingMinutes", count = 8))),
            CardDetails.extraRows(article),
        )
        assertEquals(emptyList(), CardDetails.extraRows(card(CardType.Link)))
        assertEquals(emptyList(), CardDetails.extraRows(card(CardType.Text).copy(readingMinutes = 3)))
    }
}
