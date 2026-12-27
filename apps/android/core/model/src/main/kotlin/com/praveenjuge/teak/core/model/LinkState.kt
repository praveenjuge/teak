package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale

@Serializable
data class LinkPrice(val amount: Double, val currency: String? = null)

/** Every sentence for one done verb, one catalog key each: the web words these with a select, which native text can't use. */
data class DoneWords(val markAs: UiText, val markAsNot: UiText, val state: UiText, val markedAs: UiText, val markedAsNot: UiText)

object LinkState {
    fun doneVerb(category: String?): String = category?.let(ServedLists.current.linkCategoryDoneVerbs::get) ?: "done"

    fun words(verb: String): DoneWords? = when (verb) {
        "read" -> DoneWords(
            UiText.of("native.done.markAs.read"), UiText.of("native.done.markAsNot.read"), UiText.of("native.done.state.read"),
            UiText.of("native.done.markedAs.read"), UiText.of("native.done.markedAsNot.read"),
        )
        "watched" -> DoneWords(
            UiText.of("native.done.markAs.watched"), UiText.of("native.done.markAsNot.watched"), UiText.of("native.done.state.watched"),
            UiText.of("native.done.markedAs.watched"), UiText.of("native.done.markedAsNot.watched"),
        )
        "listened" -> DoneWords(
            UiText.of("native.done.markAs.listened"), UiText.of("native.done.markAsNot.listened"), UiText.of("native.done.state.listened"),
            UiText.of("native.done.markedAs.listened"), UiText.of("native.done.markedAsNot.listened"),
        )
        "bought" -> DoneWords(
            UiText.of("native.done.markAs.bought"), UiText.of("native.done.markAsNot.bought"), UiText.of("native.done.state.bought"),
            UiText.of("native.done.markedAs.bought"), UiText.of("native.done.markedAsNot.bought"),
        )
        "cooked" -> DoneWords(
            UiText.of("native.done.markAs.cooked"), UiText.of("native.done.markAsNot.cooked"), UiText.of("native.done.state.cooked"),
            UiText.of("native.done.markedAs.cooked"), UiText.of("native.done.markedAsNot.cooked"),
        )
        "played" -> DoneWords(
            UiText.of("native.done.markAs.played"), UiText.of("native.done.markAsNot.played"), UiText.of("native.done.state.played"),
            UiText.of("native.done.markedAs.played"), UiText.of("native.done.markedAsNot.played"),
        )
        "done" -> DoneWords(
            UiText.of("native.done.markAs.done"), UiText.of("native.done.markAsNot.done"), UiText.of("native.done.state.done"),
            UiText.of("native.done.markedAs.done"), UiText.of("native.done.markedAsNot.done"),
        )
        else -> null
    }

    private fun wordsFor(category: String?): DoneWords = words(doneVerb(category)) ?: requireNotNull(words("done"))

    fun toggleText(category: String?, isDone: Boolean): UiText = wordsFor(category).let { if (isDone) it.state else it.markAs }

    fun toggledText(category: String?, isDone: Boolean): UiText = wordsFor(category).let { if (isDone) it.markedAs else it.markedAsNot }

    fun priceText(price: LinkPrice, locale: Locale = Locale.getDefault()): UiText =
        if (price.amount == 0.0) UiText.of("native.details.free") else UiText.verbatim(formatAmount(price, locale))

    private fun formatAmount(price: LinkPrice, locale: Locale): String {
        val currency = price.currency?.let { runCatching { Currency.getInstance(it) }.getOrNull() }
        if (currency != null) {
            return NumberFormat.getCurrencyInstance(locale).apply {
                this.currency = currency
                val digits = currency.defaultFractionDigits.coerceAtLeast(0)
                minimumFractionDigits = digits
                maximumFractionDigits = digits
            }.format(price.amount)
        }
        return NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 2 }.format(price.amount)
    }
}
