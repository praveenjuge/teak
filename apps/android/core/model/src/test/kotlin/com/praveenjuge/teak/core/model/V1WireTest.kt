package com.praveenjuge.teak.core.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * Reads every sample in `v1Samples.json` (made from the `/v1` Effect Schemas by `packages/api`) into its generated
 * model, writes it back, and expects what the generator says the model keeps. Apple's `V1WireTests` reads the same
 * samples.
 */
class V1WireTest {
    // The app's own settings (`teakJson` in core:data).
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        coerceInputValues = true
    }

    private val samples = Fixtures.json.parseToJsonElement(Fixtures.text("v1Samples")).jsonObject

    private val operations = V1Wire.Operations.all.associateBy { it.id }

    @Test
    fun `every operation with samples has a generated operation`() {
        assertTrue(operations.size > 100, "found ${operations.size} operations")
        for (id in samples.keys) {
            assertTrue(id in operations, "no V1Wire.Operations.$id")
        }
    }

    @Test
    fun `every sample answer and body reads and writes back what the model keeps`() {
        var checked = 0
        for ((id, entry) in samples) {
            val operation = operations.getValue(id)
            for ((kind, serializer) in listOf("answers" to operation.answer, "bodies" to operation.body)) {
                val rows = entry.jsonObject[kind] as? JsonArray ?: continue
                for ((index, row) in rows.withIndex()) {
                    val sent = row.jsonObject.getValue("sent")
                    val kept = row.jsonObject.getValue("kept")
                    val written = roundTrip(serializer, sent, "$id $kind[$index]")
                    assertSameJson(kept, written, "$id $kind[$index]")
                    checked++
                }
            }
        }
        assertTrue(checked > 300, "checked $checked samples")
    }

    @Test
    fun `an enum value this version doesn't know reads as Unknown`() {
        val folder = json.decodeFromString(
            V1Wire.Folder.serializer(),
            """{"id":"f","name":"Reading","color":"chartreuse","kind":"smart","createdAt":1,"updatedAt":2}""",
        )
        assertEquals(V1Wire.FolderColor.Unknown, folder.color)
        assertEquals(V1Wire.FolderKind.Smart, folder.kind)
    }

    @Test
    fun `a clearable body field sends null, and one left out sends nothing`() {
        val cleared = json.encodeToString(V1Wire.FolderUpdateRequest.serializer(), V1Wire.FolderUpdateRequest(color = V1Wire.Clearable.Clear))
        assertEquals("""{"color":null}""", cleared)
        val set = json.encodeToString(
            V1Wire.FolderUpdateRequest.serializer(),
            V1Wire.FolderUpdateRequest(name = "Reading", color = V1Wire.Clearable.of(V1Wire.FolderColor.Teal)),
        )
        assertEquals("""{"name":"Reading","color":"teal"}""", set)
        assertEquals("""{"note":null}""", json.encodeToString(V1Wire.HighlightUpdateRequest.serializer(), V1Wire.HighlightUpdateRequest(V1Wire.Clearable.Clear)))
    }

    @Test
    fun `an operation fills its path one segment per parameter`() {
        assertEquals("/v1/cards/a%2Fb%20c/favorite", V1Wire.Operations.setCardFavorite.path(mapOf("cardId" to "a/b c")))
    }

    @Suppress("UNCHECKED_CAST")
    private fun roundTrip(serializer: KSerializer<*>, sent: JsonElement, label: String): JsonElement {
        val typed = serializer as KSerializer<Any?>
        val value = try {
            json.decodeFromJsonElement(typed, sent)
        } catch (error: Exception) {
            fail("$label didn't read: ${error.message}\n$sent")
        }
        return json.encodeToJsonElement(typed, value)
    }

    private fun assertSameJson(expected: JsonElement, actual: JsonElement, label: String) {
        assertTrue(same(expected, actual), "$label wrote\n$actual\nnot\n$expected")
    }

    private fun same(a: JsonElement, b: JsonElement): Boolean = when {
        a is JsonNull || b is JsonNull -> a is JsonNull && b is JsonNull
        a is JsonObject && b is JsonObject -> a.keys == b.keys && a.keys.all { same(a.getValue(it), b.getValue(it)) }
        a is JsonArray && b is JsonArray -> a.size == b.size && a.indices.all { same(a[it], b[it]) }
        a is JsonPrimitive && b is JsonPrimitive -> when {
            a.isString || b.isString -> a.isString && b.isString && a.content == b.content
            a.booleanOrNull != null || b.booleanOrNull != null -> a.booleanOrNull == b.booleanOrNull
            else -> a.doubleOrNull == b.doubleOrNull
        }
        else -> false
    }
}
