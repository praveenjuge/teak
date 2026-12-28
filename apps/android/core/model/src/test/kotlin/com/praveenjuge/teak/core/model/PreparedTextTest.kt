package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class PreparedTextTest {
    @Serializable
    private data class Link(val signed: String, val view: String, val url: String)

    @Serializable
    private data class Markdown(val name: String, val prepared: JsonObject, val blocks: List<PreparedBlock>)

    @Serializable
    private data class CodeColors(val code: String, val colors: List<Int>? = null)

    @Serializable
    private data class Code(val code: String, val prepared: JsonObject)

    @Serializable
    private data class Rows(val links: List<Link>, val markdown: List<Markdown>, val code: List<Code>)

    private val rows = Fixtures.load<Rows>("preparedText")

    @Test
    fun `asks for the prepared version with the file's own link`() {
        for (row in rows.links) assertEquals(row.url, PreparedText.url(row.signed, row.view))
        assertNull(PreparedText.url("not a link", "markdown"))
    }

    @Test
    fun `turns prepared Markdown into the blocks the app draws`() {
        for (row in rows.markdown) {
            assertEquals(PreparedText.Document(row.blocks), PreparedText.parse(row.prepared.toString()), row.name)
        }
    }

    @Test
    fun `keeps code and its colors, which cover all of it`() {
        for (row in rows.code) {
            val expected = Fixtures.json.decodeFromString<CodeColors>(row.prepared.toString())
            assertEquals(PreparedText.Code(row.code, expected.colors), PreparedText.parse(row.prepared.toString()))
            expected.colors?.let { colors -> assertEquals(row.code.length, colors.filterIndexed { index, _ -> index % 2 == 0 }.sum()) }
        }
    }

    @Test
    fun `refuses a kind it doesn't know`() {
        assertFailsWith<IllegalArgumentException> { PreparedText.parse("""{"kind":"slides"}""") }
    }
}
