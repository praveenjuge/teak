package com.praveenjuge.teak.core.data.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * Whether an answer shows work that can still change it, so a live view keeps reading: a card with a processing stage
 * pending or in progress, or a summary marked `isProcessing`, a job running (on its own or under `job`, as an export
 * is), or a summary about to be rebuilt (`isRefreshing`). A list's cards are under `items`, the tag summary under
 * `summary`. The web's `lib/workInProgress.ts` and Apple's
 * `WorkInProgress` read answers the same way.
 */
internal object WorkInProgress {
    private val runningStatuses = setOf("importing", "in_progress", "parsing", "pending", "queued", "running", "undoing", "uploading")
    private val runningStages = setOf("pending", "in_progress")
    private val nested = listOf("items", "summary", "job")

    fun holds(value: JsonElement, depth: Int = 0): Boolean {
        if (depth > 4) return false
        if (value is JsonArray) return value.any { holds(it, depth + 1) }
        val record = value as? JsonObject ?: return false
        record["processingStatus"]?.let { stages ->
            return (stages as? JsonObject)?.values?.any { stage ->
                ((stage as? JsonObject)?.get("status") as? JsonPrimitive)?.contentOrNull in runningStages
            } ?: false
        }
        if (record.flag("isRefreshing") || record.flag("isProcessing")) return true
        if ((record["status"] as? JsonPrimitive)?.contentOrNull in runningStatuses) return true
        return nested.any { key -> record[key]?.let { holds(it, depth + 1) } ?: false }
    }

    private fun JsonObject.flag(key: String) = (get(key) as? JsonPrimitive)?.booleanOrNull == true
}
