package com.praveenjuge.teak.core.data

object Analytics {
    @Volatile var recorder: ((event: String, properties: Map<String, Any>) -> Unit)? = null

    fun capture(event: String, properties: Map<String, Any> = emptyMap()) {
        recorder?.invoke(event, properties)
    }
}

fun reportCardLimit() = Analytics.capture("card_limit_reached", mapOf("source" to "android"))
