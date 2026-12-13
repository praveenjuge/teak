package com.praveenjuge.teak.core.model

sealed interface UiText {
    data class Message(val key: String, val count: Int? = null, val args: List<Any> = emptyList()) : UiText

    data class Verbatim(val text: String) : UiText

    companion object {
        fun of(key: String, vararg args: Any, count: Int? = null): UiText = Message(key, count, args.toList())

        fun verbatim(text: String): UiText = Verbatim(text)
    }
}
