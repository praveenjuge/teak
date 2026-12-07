package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Runs the rows in `palette.json`, which the server's `parsePaletteHex`, the web's `paletteEditing` and Apple's `PaletteEdit` run too. */
class PaletteEditTest {
    @Serializable
    private data class Typed(val input: String, val hex: String?)

    @Serializable
    private data class Editing(
        val name: String,
        val colors: List<String>,
        val type: String? = null,
        val deleted: Boolean? = null,
        val canAdd: Boolean,
        val canRemove: Boolean,
    )

    @Serializable
    private data class Contains(val colors: List<String>, val input: String, val contains: Boolean)

    @Serializable
    private data class Rows(val typed: List<Typed>, val editing: List<Editing>, val contains: List<Contains>)

    private val rows = Fixtures.load<Rows>("palette")

    private fun palette(hexes: List<String>, type: String? = null, deleted: Boolean? = null) = Card(
        id = "p1",
        creationTime = 0.0,
        type = if (type == "image") CardType.Image else CardType.Palette,
        colors = hexes.map { CardColor(it) },
        isDeleted = deleted,
    )

    @Test
    fun `reads the hex codes the server takes`() {
        for (row in rows.typed) assertEquals(row.hex, PaletteEdit.normalizedHex(row.input), row.input)
    }

    @Test
    fun `edits a palette when the server would`() {
        for (row in rows.editing) {
            val card = palette(row.colors, row.type, row.deleted)
            assertEquals(row.canAdd, PaletteEdit.canAdd(card), row.name)
            assertEquals(row.canRemove, PaletteEdit.canRemove(card), row.name)
        }
    }

    @Test
    fun `finds a color however it's written`() {
        for (row in rows.contains) {
            assertEquals(row.contains, PaletteEdit.contains(palette(row.colors), row.input), "${row.colors} has ${row.input}")
        }
    }

    @Test
    fun `reads a stored color without its alpha`() {
        assertEquals("#FF0000", PaletteEdit.storedHex(CardColor("#ff000080")))
        assertEquals("#FF0000", PaletteEdit.storedHex(CardColor("F00")))
        assertEquals("#4ECDC4", PaletteEdit.storedHex(CardColor(" #4ecdc4 ")))
        assertNull(PaletteEdit.storedHex(CardColor("red")))
    }
}
