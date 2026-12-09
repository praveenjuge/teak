package com.praveenjuge.teak.core.model

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** Where a text card came from: "From example.com", linking to [url]. */
data class CardSource(val host: String, val url: String, val title: String?)

/** Detail rows the web shows beyond the basics: price, source, published date, reading time and camera facts. */
object CardDetails {
    /**
     * "Mar 5, 2024" (the medium date in [locale]) in UTC, from `linkPublishedAt`: an ISO time the server has
     * already checked, or null when there's none.
     */
    fun publishedDate(value: String?, locale: Locale = Locale.getDefault()): String? {
        val instant = value?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
        return DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).withZone(ZoneOffset.UTC).format(instant)
    }

    /** The site a text or quote card was saved from, when its URL has a host. */
    fun source(card: Card): CardSource? {
        if (card.type != CardType.Text && card.type != CardType.Quote) return null
        val url = card.sourceUrl?.trim()?.takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: return null
        val host = UrlHost.normalize(url) ?: return null
        return CardSource(UrlHost.forDisplay(host), url, card.sourceTitle?.trim()?.takeIf(String::isNotEmpty))
    }

    fun extraRows(
        card: Card,
        locale: Locale = Locale.getDefault(),
    ): List<DetailRow> = buildList {
        val category = card.metadata?.linkCategory
        if (card.type == CardType.Link) {
            category?.price?.let { add(DetailRow(UiText.of("native.details.price"), LinkState.priceText(it, locale))) }
            publishedDate(card.metadata?.linkPreview?.publishedAt, locale)?.let { add(DetailRow(UiText.of("native.details.published"), it)) }
            card.readingMinutes?.let {
                add(DetailRow(UiText.of("native.details.readingTime"), UiText.of("native.details.readingMinutes", count = it)))
            }
        }
        if (card.type == CardType.Image) addAll(Exif.rows(card.fileMetadata?.exif, locale))
    }
}
