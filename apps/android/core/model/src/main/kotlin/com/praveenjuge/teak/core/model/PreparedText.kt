package com.praveenjuge.teak.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * A text file as the server prepares it (packages/shared/text/preparedText.ts): Markdown already parsed and code already
 * coloured, so the app only draws. Notes keep [MarkdownBlocks], since they are written offline.
 */
sealed interface PreparedText {
    data class Document(val blocks: List<PreparedBlock>) : PreparedText

    data class Code(val text: String, val colors: List<Int>?) : PreparedText {
        /** Rows of code to draw together, with their colors, and how many characters wide the widest is. */
        data class Chunk(val text: String, val colors: List<Int>, val columns: Int)

        /** The code in chunks, so only what is on screen is drawn. A row past [maxColumns] goes on in the next one. */
        fun chunks(rows: Int, maxColumns: Int): List<Chunk> = CodeChunker(rows, maxColumns).also { it.add(this) }.finish()
    }

    companion object {
        private const val PATH = "/__prepared/v1/"

        /** The prepared version of a file, from its own signed link: one signature covers both. */
        fun url(signedUrl: String, view: String): String? {
            val host = signedUrl.indexOf("://").takeIf { it > 0 } ?: return null
            val path = signedUrl.indexOf('/', host + 3).takeIf { it > 0 } ?: return null
            return signedUrl.substring(0, path) + PATH + view + signedUrl.substring(path)
        }

        fun parse(json: String): PreparedText {
            val root = Json.parseToJsonElement(json).jsonObject
            return when (val kind = root.string("kind")) {
                "markdown" -> Document(PreparedBlocks.of(root.getValue("nodes").jsonArray))
                "code" -> Code(root.string("code").orEmpty(), root.colors())
                else -> throw IllegalArgumentException("Unknown prepared text: $kind")
            }
        }
    }
}

private class CodeChunker(private val rowsPerChunk: Int, private val maxColumns: Int) {
    private val chunks = mutableListOf<PreparedText.Code.Chunk>()
    private val text = StringBuilder()
    private val colors = mutableListOf<Int>()
    private var rows = 0
    private var column = 0
    private var widest = 0

    fun add(code: PreparedText.Code) {
        val runs = code.colors ?: listOf(code.text.length, 0)
        var start = 0
        for (index in 0 until runs.size - 1 step 2) {
            val end = (start + runs[index]).coerceAtMost(code.text.length)
            while (start < end) {
                val lineEnd = code.text.indexOf('\n', start).takeIf { it in start until end } ?: end
                var cut = minOf(lineEnd, start + maxColumns - column)
                // An emoji's two halves stay together.
                if (cut < lineEnd && cut > start && code.text[cut - 1].isHighSurrogate()) cut -= 1
                append(code.text.substring(start, cut), runs[index + 1])
                start = cut
                if (cut == lineEnd && lineEnd < end) {
                    start += 1
                    endRow()
                } else if (cut < lineEnd) {
                    endRow()
                }
            }
        }
    }

    private fun append(piece: String, color: Int) {
        if (piece.isEmpty()) return
        text.append(piece)
        colors += listOf(piece.length, color)
        column += piece.length
        widest = maxOf(widest, column)
    }

    private fun endRow() {
        rows += 1
        column = 0
        if (rows == rowsPerChunk) flush() else append("\n", 0).also { column = 0 }
    }

    private fun flush() {
        chunks += PreparedText.Code.Chunk(text.toString(), colors.toList(), widest)
        text.clear()
        colors.clear()
        rows = 0
        widest = 0
    }

    fun finish(): List<PreparedText.Code.Chunk> {
        if (text.isNotEmpty() || chunks.isEmpty()) flush()
        return chunks
    }
}

/** What a piece of code is, in the order of `CODE_COLORS`. */
enum class CodeColor { Plain, Comment, Keyword, Number, String, Title, Type, Selector }

@Serializable
data class PreparedSpan(
    val text: String,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val strike: Boolean = false,
    val code: Boolean = false,
    /** A footnote's number. */
    val raised: Boolean = false,
    val link: String? = null,
)

@Serializable
data class PreparedListItem(val marker: String, val blocks: List<PreparedBlock>, val checked: Boolean? = null)

@Serializable
data class PreparedCell(val text: List<PreparedSpan>, val align: String? = null)

@Serializable
sealed interface PreparedBlock {
    @Serializable
    @SerialName("heading")
    data class Heading(val level: Int, val text: List<PreparedSpan>) : PreparedBlock

    @Serializable
    @SerialName("paragraph")
    data class Paragraph(val text: List<PreparedSpan>) : PreparedBlock

    @Serializable
    @SerialName("code")
    data class Code(val text: String, val colors: List<Int>? = null) : PreparedBlock

    @Serializable
    @SerialName("quote")
    data class Quote(val blocks: List<PreparedBlock>) : PreparedBlock

    @Serializable
    @SerialName("list")
    data class ListBlock(val items: List<PreparedListItem>) : PreparedBlock

    @Serializable
    @SerialName("table")
    data class Table(val rows: List<List<PreparedCell>>) : PreparedBlock

    @Serializable
    @SerialName("rule")
    data object Rule : PreparedBlock
}

private fun JsonObject.string(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull

private fun JsonObject.int(key: String): Int? = (get(key) as? JsonPrimitive)?.intOrNull

private fun JsonObject.colors(): List<Int>? =
    get("colors")?.takeIf { it !is JsonNull }?.jsonArray?.map { it.jsonPrimitive.intOrNull ?: 0 }

private val JsonObject.tag: String get() = string("tag").orEmpty()

private val JsonObject.children: List<JsonElement> get() = (get("children") as? JsonArray).orEmpty()

private object PreparedBlocks {
    private val headings = setOf("h1", "h2", "h3", "h4", "h5", "h6")
    private val blockTags = headings + setOf("blockquote", "hr", "notes", "ol", "p", "pre", "table", "ul")

    fun of(nodes: List<JsonElement>): List<PreparedBlock> {
        val blocks = mutableListOf<PreparedBlock>()
        val loose = mutableListOf<JsonElement>()
        fun paragraph(nodes: List<JsonElement>) {
            val text = spans(nodes)
            if (text.isNotEmpty()) blocks += PreparedBlock.Paragraph(text)
        }
        for (node in nodes) {
            val element = (node as? JsonObject)?.takeIf { it.tag in blockTags }
            if (element == null) {
                loose += node
                continue
            }
            paragraph(loose)
            loose.clear()
            when (val tag = element.tag) {
                "p" -> paragraph(element.children)
                "hr" -> blocks += PreparedBlock.Rule
                "pre" -> blocks += PreparedBlock.Code(element.string("code").orEmpty().removeSuffix("\n"), element.colors())
                "blockquote" -> blocks += PreparedBlock.Quote(of(element.children))
                "ul" -> blocks += list(element.children) { "•" }
                "ol" -> (element.int("start") ?: 1).let { start -> blocks += list(element.children) { "${start + it}." } }
                "notes" -> {
                    blocks += PreparedBlock.Rule
                    blocks += list(element.children) { "${it + 1}." }
                }
                "table" -> blocks += table(element)
                else -> blocks += PreparedBlock.Heading(tag.drop(1).toInt(), spans(element.children))
            }
        }
        paragraph(loose)
        return blocks
    }

    private fun list(children: List<JsonElement>, marker: (Int) -> String) = PreparedBlock.ListBlock(
        children.filterIsInstance<JsonObject>().mapIndexed { index, item ->
            PreparedListItem(marker(index), of(item.children), checked(item.children))
        },
    )

    /** A task's box opens the item, or its first paragraph. */
    private fun checked(children: List<JsonElement>): Boolean? {
        val first = children.firstNotNullOfOrNull { it as? JsonObject } ?: return null
        return when (first.tag) {
            "check" -> (first["checked"] as? JsonPrimitive)?.booleanOrNull
            "p" -> checked(first.children)
            else -> null
        }
    }

    private fun table(element: JsonObject): PreparedBlock.Table {
        fun rows(node: JsonObject): List<JsonObject> =
            if (node.tag == "tr") listOf(node) else node.children.filterIsInstance<JsonObject>().flatMap(::rows)
        return PreparedBlock.Table(
            rows(element).map { row ->
                row.children.filterIsInstance<JsonObject>().map { PreparedCell(spans(it.children), it.string("align")) }
            },
        )
    }

    private fun spans(nodes: List<JsonElement>): List<PreparedSpan> = SpanBuilder().apply { add(nodes, PreparedSpan("")) }.finish()

    /** Text as a page shows it: spaces and line ends run together, and only a `br` breaks a line. */
    private class SpanBuilder {
        private val spans = mutableListOf<PreparedSpan>()
        private var open = StringBuilder()
        private var style = PreparedSpan("")
        private var spaced = true

        fun add(nodes: List<JsonElement>, style: PreparedSpan) {
            for (node in nodes) {
                when (node) {
                    is JsonPrimitive -> append(node.content, style)
                    is JsonObject -> add(node, style)
                    else -> Unit
                }
            }
        }

        private fun add(node: JsonObject, style: PreparedSpan) {
            when (node.tag) {
                "strong" -> add(node.children, style.copy(bold = true))
                "em" -> add(node.children, style.copy(italic = true))
                "del" -> add(node.children, style.copy(strike = true))
                "code" -> add(node.children, style.copy(code = true))
                "a" -> add(node.children, style.copy(link = node.string("href")))
                "img" -> {
                    val src = node.string("src").orEmpty()
                    append(node.string("alt").orEmpty().ifBlank { src }, style.copy(link = style.link ?: src))
                }
                "br" -> {
                    trimEnd()
                    open.append('\n')
                    spaced = true
                }
                "noteRef" -> append(node.int("number").toString(), style.copy(raised = true))
                "check", "noteBack" -> Unit
                else -> add(node.children, style)
            }
        }

        private fun append(text: String, next: PreparedSpan) {
            if (next != style) {
                close()
                style = next
            }
            for (char in text) {
                val space = char == ' ' || char == '\n' || char == '\t' || char == '\r'
                if (!space) open.append(char) else if (!spaced) open.append(' ')
                spaced = space
            }
        }

        private fun close() {
            if (open.isNotEmpty()) spans += style.copy(text = open.toString())
            open = StringBuilder()
        }

        private fun trimEnd() {
            if (open.endsWith(' ')) {
                open.setLength(open.length - 1)
            } else if (open.isEmpty() && spans.lastOrNull()?.text?.endsWith(' ') == true) {
                val last = spans.removeAt(spans.lastIndex)
                if (last.text.length > 1) spans += last.copy(text = last.text.dropLast(1))
            }
        }

        fun finish(): List<PreparedSpan> {
            trimEnd()
            close()
            return spans
        }
    }
}
