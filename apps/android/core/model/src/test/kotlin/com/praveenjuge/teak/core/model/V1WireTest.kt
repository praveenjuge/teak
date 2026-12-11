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
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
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

    @Test
    fun `every query sample writes the query items the API reads`() {
        var checked = 0
        for ((id, entry) in samples) {
            val rows = entry.jsonObject["queries"] as? JsonArray ?: continue
            val serializer = V1Wire.queries[id] ?: fail("no V1Wire.queries[$id]")
            for ((index, row) in rows.withIndex()) {
                val query = json.decodeFromJsonElement(serializer, row.jsonObject.getValue("sent"))
                val expected = row.jsonObject.getValue("items").jsonArray.map { pair ->
                    pair.jsonArray[0].jsonPrimitive.content to pair.jsonArray[1].jsonPrimitive.content
                }
                assertEquals(expected, query.items, "$id queries[$index]")
                checked++
            }
        }
        assertTrue(checked > 30, "checked $checked query samples")
    }

    @Test
    fun `a query number is written as JavaScript writes it`() {
        assertEquals("1700000000000", V1Wire.queryNumber(1.7e12))
        assertEquals("1.5", V1Wire.queryNumber(1.5))
        assertEquals("0.00001", V1Wire.queryNumber(1e-5))
        assertEquals("-3", V1Wire.queryNumber(-3.0))
    }

    @Test
    fun `a request carries its path parameters, query and body`() {
        val read = V1Wire.Requests.getCard("abc", V1Wire.GetCardQuery(includeTrashed = true))
        assertEquals(V1Wire.Operations.getCard, read.operation)
        assertEquals(mapOf("cardId" to "abc"), read.parameters)
        assertEquals(listOf("includeTrashed" to "true"), read.query)
        val write = V1Wire.Requests.setCardFavorite("abc", V1Wire.FavoriteRequest(isFavorited = true))
        assertEquals(emptyList(), write.query)
        assertEquals(true, write.body?.isFavorited)
        val list = V1Wire.Requests.listCards(V1Wire.ListCardsQuery(type = listOf(V1Wire.CardType.Link, V1Wire.CardType.Image), limit = 20))
        assertEquals(listOf("limit" to "20", "type" to "link", "type" to "image"), list.query)
    }

    @Test
    fun `a refusal's code reads as an ErrorCode, and a new one as Unknown`() {
        val known = json.decodeFromString(V1Wire.ApiError.serializer(), """{"code":"PIN_LIMIT_REACHED","error":"Too many pins"}""")
        assertEquals(V1Wire.ErrorCode.PinLimitReached, known.code)
        val unknown = json.decodeFromString(V1Wire.ApiError.serializer(), """{"code":"SOMETHING_NEW","error":"x","retryAt":null}""")
        assertEquals(V1Wire.ErrorCode.Unknown, unknown.code)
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
