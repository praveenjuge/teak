package com.praveenjuge.teak.core.model

import org.junit.Test
import kotlin.test.assertEquals

// Tables in notes. How notes split into blocks is in markdownBlocks.json (MarkdownBlocksTest); these cover what the
// rows can't. Apple's NoteTableTests has the same two.

private const val LINK_ID = "k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b"

class NoteBlocksTest {
    @Test
    fun `keeps every column of a wide table`() {
        val header = (1..12).map { "Column $it" }
        val row = (1..12).map { "Value $it" }
        val note = listOf(
            "| ${header.joinToString(" | ")} |",
            "|" + " --- |".repeat(12),
            "| ${row.joinToString(" | ")} |",
        ).joinToString("\n")
        assertEquals(listOf(MarkdownBlock.Table(MarkdownTable(header, listOf(row)))), MarkdownBlocks.parse(note))
    }

    @Test
    fun `keeps card links and escaped pipes inside cells`() {
        val table = MarkdownBlocks.parse("| Card | Note |\n| --- | --- |\n| [[Plan\\|teak:$LINK_ID]] | a \\| b |").first() as MarkdownBlock.Table
        assertEquals(listOf(listOf("[[Plan|teak:$LINK_ID]]", "a | b")), table.table.rows)
        assertEquals(listOf(LINK_ID), CardLinks.find(table.table.rows[0][0]).map { it.id })
    }
}
