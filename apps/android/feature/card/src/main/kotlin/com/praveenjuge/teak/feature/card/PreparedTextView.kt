package com.praveenjuge.teak.feature.card

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.praveenjuge.teak.core.i18n.tr
import com.praveenjuge.teak.core.model.CodeColor
import com.praveenjuge.teak.core.model.PreparedBlock
import com.praveenjuge.teak.core.model.PreparedListItem
import com.praveenjuge.teak.core.model.PreparedSpan
import com.praveenjuge.teak.core.model.PreparedText

/** A text file, drawn from what the server prepared: nothing is parsed or coloured here. */
@Composable
internal fun PreparedTextView(text: PreparedText, modifier: Modifier = Modifier) {
    SelectionContainer(modifier) {
        when (text) {
            is PreparedText.Code -> CodeView(text.text.removeSuffix("\n"), text.colors, MaterialTheme.typography.bodySmall)
            is PreparedText.Document -> TextSurface {
                PreparedBlocks(text.blocks, MaterialTheme.typography.bodyMedium, inlineStyles())
            }
        }
    }
}

@Composable
private fun PreparedBlocks(blocks: List<PreparedBlock>, style: TextStyle, inline: InlineStyles) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        blocks.forEach { block -> PreparedBlockView(block, style, inline) }
    }
}

@Composable
private fun PreparedBlockView(block: PreparedBlock, style: TextStyle, inline: InlineStyles) {
    when (block) {
        is PreparedBlock.Heading -> Spans(block.text, headingStyle(style, block.level), inline, Modifier.semantics { heading() })
        is PreparedBlock.Paragraph -> Spans(block.text, style, inline)
        is PreparedBlock.Code -> CodeView(block.text, block.colors, style.copy(fontSize = style.fontSize * 0.85f))
        is PreparedBlock.Quote -> QuoteFrame {
            PreparedBlocks(block.blocks, style.copy(color = MaterialTheme.colorScheme.onSurfaceVariant), inline)
        }
        is PreparedBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            block.items.forEach { item -> ListItem(item, style, inline) }
        }
        is PreparedBlock.Table -> if (block.rows.isNotEmpty()) {
            TableFrame(rows = block.rows.size, columns = block.rows.maxOf { it.size }) { row, column, weight ->
                val cell = block.rows[row].getOrNull(column)
                val align = when (cell?.align) {
                    "center" -> TextAlign.Center
                    "right" -> TextAlign.End
                    else -> TextAlign.Start
                }
                Spans(cell?.text.orEmpty(), style.copy(fontWeight = weight ?: style.fontWeight, textAlign = align), inline, Modifier.fillMaxWidth())
            }
        }
        PreparedBlock.Rule -> HorizontalDivider(Modifier.padding(vertical = 4.dp))
    }
}

@Composable
private fun ListItem(item: PreparedListItem, style: TextStyle, inline: InlineStyles) {
    val checked = item.checked
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (checked == null) {
            Text(item.marker, style = style, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            val state = if (checked) tr("native.notes.checked") else tr("native.notes.unchecked")
            Checkbox(checked = checked, onCheckedChange = null, modifier = Modifier.semantics { stateDescription = state })
        }
        PreparedBlocks(item.blocks, style, inline)
    }
}

@Composable
private fun Spans(spans: List<PreparedSpan>, style: TextStyle, inline: InlineStyles, modifier: Modifier = Modifier) {
    Text(remember(spans, inline) { styledText(spans, inline) }, style = style, modifier = modifier)
}

internal fun styledText(spans: List<PreparedSpan>, inline: InlineStyles): AnnotatedString = buildAnnotatedString {
    for (span in spans) {
        val style = SpanStyle(
            fontWeight = if (span.bold) FontWeight.Bold else null,
            fontStyle = if (span.italic) FontStyle.Italic else null,
            textDecoration = if (span.strike) TextDecoration.LineThrough else null,
            baselineShift = if (span.raised) BaselineShift.Superscript else null,
        ).let { if (span.code) it.merge(inline.code) else it }.let { if (span.raised) it.copy(fontSize = 0.7.em) else it }
        val url = safeExternalUrl(span.link)
        if (url == null) {
            withStyle(style) { append(span.text) }
        } else {
            withLink(LinkAnnotation.Url(url, inline.link)) { withStyle(style) { append(span.text) } }
        }
    }
}

private val CodeShape = RoundedCornerShape(10.dp)
private val CodeBackground = Color(0xFF1E1E1E)

/** The web's code colors (sourceCodePreview.css), on the same dark panel in both themes. */
private fun colorOf(color: CodeColor): Color = when (color) {
    CodeColor.Plain -> Color(0xFF9CDCFE)
    CodeColor.Comment -> Color(0xFF6A9955)
    CodeColor.Keyword -> Color(0xFF569CD6)
    CodeColor.Number -> Color(0xFFB5CEA8)
    CodeColor.String -> Color(0xFFCE9178)
    CodeColor.Title -> Color(0xFFDCDCAA)
    CodeColor.Type -> Color(0xFF4EC9B0)
    CodeColor.Selector -> Color(0xFFD7BA7D)
}

internal fun coloredCode(code: String, colors: List<Int>?): AnnotatedString = buildAnnotatedString {
    append(code)
    var start = 0
    colors.orEmpty().chunked(2).forEach { run ->
        val end = (start + run[0]).coerceAtMost(code.length)
        val color = CodeColor.entries.getOrNull(run.getOrElse(1) { 0 }) ?: CodeColor.Plain
        if (color != CodeColor.Plain && end > start) addStyle(SpanStyle(color = colorOf(color)), start, end)
        start = end
    }
}

private const val CHUNK_ROWS = 25
private const val LONG_CODE_ROWS = 200
private const val MAX_COLUMNS = 1000

@Composable
private fun CodeView(code: String, colors: List<Int>?, style: TextStyle) {
    val chunks = remember(code, colors) { PreparedText.Code(code, colors).chunks(CHUNK_ROWS, MAX_COLUMNS) }
    val textStyle = style.copy(fontFamily = FontFamily.Monospace, color = colorOf(CodeColor.Plain))
    val panel = Modifier.fillMaxWidth().background(CodeBackground, CodeShape).horizontalScroll(rememberScrollState())
    if (chunks.size * CHUNK_ROWS <= LONG_CODE_ROWS) {
        Column(panel.padding(14.dp)) { chunks.forEach { ChunkView(it, textStyle) } }
        return
    }
    // Long code scrolls on its own, as on the web, and only the rows on screen are drawn.
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val width = remember(chunks, textStyle, density) {
        with(density) { (measurer.measure("0".repeat(100), textStyle).size.width / 100f * chunks.maxOf { it.columns }).toDp() }
    }
    val height = with(density) { LocalWindowInfo.current.containerSize.height.toDp() } * 0.7f
    // Its own element, or the sideways scroll hides this one from screen readers.
    Box(panel) {
        LazyColumn(Modifier.height(height).width(width + 28.dp), contentPadding = PaddingValues(14.dp)) {
            items(chunks) { ChunkView(it, textStyle) }
        }
    }
}

@Composable
private fun ChunkView(chunk: PreparedText.Code.Chunk, style: TextStyle) {
    Text(remember(chunk) { coloredCode(chunk.text, chunk.colors) }, style = style, softWrap = false)
}
