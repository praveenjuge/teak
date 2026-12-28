package com.praveenjuge.teak.core.data.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** Whether an answer holds a card or job Teak is still working on: the server says so with `isProcessing`. */
internal object WorkInProgress {
    private val nested = listOf("items", "job")

    fun holds(value: JsonElement, depth: Int = 0): Boolean {
        if (depth > 4) return false
        if (value is JsonArray) return value.any { holds(it, depth + 1) }
        val record = value as? JsonObject ?: return false
        if (record.flag("isProcessing")) return true
        return nested.any { key -> record[key]?.let { holds(it, depth + 1) } ?: false }
    }

    private fun JsonObject.flag(key: String) = (get(key) as? JsonPrimitive)?.booleanOrNull == true
}
