package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import org.junit.Test
import kotlin.test.assertEquals

/** Runs the rows in `markdownBlocks.json`, which Apple's `MarkdownBlocks` runs too. */
class MarkdownBlocksTest {
    @Serializable
    private data class Item(val depth: Int, val marker: String, val text: String, val checked: Boolean? = null, val line: Int)

    @Serializable
    private data class Block(
        val type: String,
        val level: Int? = null,
        val text: String? = null,
        val items: List<Item>? = null,
        val header: List<String>? = null,
        val rows: List<List<String>>? = null,
    )

    @Serializable
    private data class Parse(val name: String, val markdown: String, val blocks: List<Block>)

    @Serializable
    private data class Plain(val markdown: String, val text: String)

    @Serializable
    private data class Rows(val parse: List<Parse>, val plainText: List<Plain>)

    private val rows = Fixtures.load<Rows>("markdownBlocks")

    private fun row(block: MarkdownBlock): Block = when (block) {
        is MarkdownBlock.Heading -> Block("heading", level = block.level, text = block.text)
        is MarkdownBlock.ListBlock -> Block("list", items = block.items.map { Item(it.depth, it.marker, it.text, it.checked, it.line) })
        is MarkdownBlock.Table -> Block("table", header = block.table.header, rows = block.table.rows)
        is MarkdownBlock.Quote -> Block("quote", text = block.text)
        is MarkdownBlock.Code -> Block("code", text = block.text)
        MarkdownBlock.Rule -> Block("rule")
        is MarkdownBlock.Paragraph -> Block("paragraph", text = block.text)
    }

    @Test
    fun `splits a note into the blocks the apps show`() {
        for (row in rows.parse) assertEquals(row.blocks, MarkdownBlocks.parse(row.markdown).map(::row), row.name)
    }

    @Test
    fun `previews a note without its syntax`() {
        for (row in rows.plainText) assertEquals(row.text, MarkdownBlocks.toPlainText(row.markdown), row.markdown)
    }
}
