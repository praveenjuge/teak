package com.praveenjuge.teak.core.model

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

data class CardSource(val host: String, val url: String, val title: String?)

object CardDetails {
    fun publishedDate(value: String?, locale: Locale = Locale.getDefault()): String? {
        val instant = value?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
        return DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).withZone(ZoneOffset.UTC).format(instant)
    }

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
