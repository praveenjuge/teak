package com.praveenjuge.teak.feature.library

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FormatQuote
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.Circle
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Highlight
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.request.ImageRequest
import coil3.request.crossfade
import com.praveenjuge.teak.core.i18n.resolve
import com.praveenjuge.teak.core.i18n.tr
import com.praveenjuge.teak.core.model.CardGrid
import com.praveenjuge.teak.core.model.CardSheet
import com.praveenjuge.teak.core.model.CardSummary
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.HighlightMatch
import com.praveenjuge.teak.core.model.LinkState
import com.praveenjuge.teak.core.model.MarkdownBlocks
import com.praveenjuge.teak.core.model.UiText
import com.praveenjuge.teak.core.model.parseHexArgb

private val TileShape = RoundedCornerShape(16.dp)
private val TilePadding = 14.dp

/** Room the favorite heart takes at a text tile's top end, so words never run under it. */
private val FavoriteInset = 18.dp

private fun firstText(vararg values: String?, fallback: UiText): UiText =
    values.firstOrNull { !it.isNullOrBlank() }?.trim()?.let(UiText::verbatim) ?: fallback

internal fun tileTitle(card: CardSummary): UiText = when (card.type) {
    CardType.Link -> firstText(card.title, card.url, fallback = UiText.of("cards.types.link"))
    CardType.Document -> firstText(card.title, card.fileName, fallback = UiText.of("native.card.preview.attachment"))
    CardType.Image -> firstText(card.title, card.fileName, fallback = UiText.of("cards.types.image"))
    CardType.Video -> firstText(card.title, card.fileName, fallback = UiText.of("cards.types.video"))
    CardType.Audio -> firstText(card.title, card.fileName, fallback = UiText.of("cards.types.audio"))
    CardType.Palette -> firstText(card.title, fallback = UiText.of("cards.types.palette"))
    CardType.Quote -> firstText(card.previewText, fallback = UiText.of("cards.types.quote"))
    CardType.Text -> firstText(card.previewText, card.title, fallback = UiText.of("native.card.note"))
}

/** A card's kind as a tile or caption names it: notes are "Note", not "Text". */
@Composable
internal fun tileKind(card: CardSummary): String =
    if (card.type == CardType.Text) tr("native.card.note") else card.type.labelText.resolve()

enum class TileSelection { NotSelecting, Unselected, Selected }

/** [highlighted] marks the card open beside the grid on wide windows. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun CardTile(
    card: CardSummary,
    selection: TileSelection,
    highlighted: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier,
    actions: List<CustomAccessibilityAction> = emptyList(),
) {
    val title = tileTitle(card).resolve()
    val spokenTitle = if (card.type == CardType.Text) remember(title) { MarkdownBlocks.toPlainText(title) } else title
    val favorite = card.isFavorited == true
    val kind = tileKind(card)
    val favoriteLabel = tr("native.library.tile.favorite")
    val doneLabel = if (card.isDone) LinkState.toggledText(card.linkCategory, isDone = true).resolve() else null
    val priceLabel = linkPriceText(card)
    val matchLabel = card.highlightMatch?.let { match ->
        tr(if (match.isNote) "native.library.highlightMatch.note" else "native.library.highlightMatch.quote") + ": " + match.text
    }
    val description = buildString {
        append(kind).append(", ").append(spokenTitle)
        if (favorite) append(", ").append(favoriteLabel)
        doneLabel?.let { append(", ").append(it) }
        priceLabel?.let { append(", ").append(it) }
        matchLabel?.let { append(", ").append(it) }
    }
    val selecting = selection != TileSelection.NotSelecting
    val selected = selection == TileSelection.Selected
    val outlined = highlighted || selected
    Box(
        modifier
            .clip(TileShape)
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .combinedClickable(
                onClickLabel = if (selecting) null else tr("native.library.tile.open"),
                onLongClickLabel = if (selecting) null else tr("native.actions.select"),
                onLongClick = onLongClick,
                onClick = onClick,
            )
            .semantics {
                contentDescription = description
                if (selecting) this.selected = selected
                if (!selecting && actions.isNotEmpty()) customActions = actions
            }
            .then(if (outlined) Modifier.border(2.dp, MaterialTheme.colorScheme.primary, TileShape) else Modifier),
    ) {
        Column(Modifier.fillMaxWidth().clearAndSetSemantics {}) {
            TileContent(card, title, badgeInset = if (!selecting && favorite) FavoriteInset else 0.dp)
            // A link shows its match above its title; other cards under what they show.
            if (card.type != CardType.Link) card.highlightMatch?.let { HighlightExcerpt(it) }
        }
        when {
            selecting -> SelectionMark(selected, Modifier.align(Alignment.BottomEnd).padding(8.dp))
            favorite -> FavoriteMark(Modifier.align(Alignment.TopEnd).padding(6.dp))
        }
    }
}

/** A link's price in the app's language: "Free", or the amount written its way. */
@Composable
private fun linkPriceText(card: CardSummary): String? =
    card.linkPrice?.let { LinkState.priceText(it, LocalConfiguration.current.locales[0]).resolve() }

@Composable
private fun TileContent(card: CardSummary, title: String, badgeInset: Dp) {
    val imageUrl = CardGrid.tileImageUrl(card)
    val price = linkPriceText(card)
    when (card.type) {
        CardType.Link -> if (imageUrl != null) {
            Box {
                TileImage(card, imageUrl)
                price?.let { PricePill(it, Modifier.align(Alignment.BottomStart).padding(8.dp)) }
            }
            HorizontalDivider()
            card.highlightMatch?.let { HighlightExcerpt(it) }
            TileFooter(title, subtitle = CardSheet.hostname(card.url)?.takeIf { it != title }, done = card.isDone)
        } else {
            card.highlightMatch?.let { HighlightExcerpt(it) }
            TileFooter(
                title,
                subtitle = listOfNotNull(price, CardSheet.hostname(card.url)?.takeIf { it != title })
                    .joinToString(" · ").ifEmpty { null },
                titleLines = 2,
                done = card.isDone,
                endInset = badgeInset,
            )
        }
        CardType.Document -> {
            if (imageUrl != null) {
                TileImage(card, imageUrl, ContentScale.Fit)
                HorizontalDivider()
            }
            TileFooter(title, icon = Icons.Outlined.Description, endInset = if (imageUrl == null) badgeInset else 0.dp)
        }
        CardType.Image -> TileImage(card, imageUrl)
        CardType.Video -> Box(contentAlignment = Alignment.Center) {
            if (imageUrl != null) {
                TileImage(card, imageUrl)
            } else {
                Box(Modifier.fillMaxWidth().aspectRatio(CardGrid.tileImageRatio(card).toFloat()).background(Color.Black))
            }
            PlayBadge()
        }
        CardType.Audio -> {
            Waveform(card.id)
            TileFooter(title)
        }
        CardType.Palette -> {
            val colors = card.colors.orEmpty().take(12).mapNotNull { parseHexArgb(it)?.let(::Color) }
            if (colors.isEmpty()) TileText(title, badgeInset) else PaletteStrip(colors)
        }
        CardType.Quote -> QuoteText(title)
        CardType.Text -> TileText(remember(title) { MarkdownBlocks.toPlainText(title) }, badgeInset)
    }
}

/** The web's `--highlight` yellow, light and dark. */
@Composable
private fun highlightColor(): Color =
    if (MaterialTheme.colorScheme.surface.luminance() < 0.5f) Color(0x9961490C) else Color(0xFFFFEB94)

/**
 * The highlight a search matched, in search results only: two lines of its passage or its note, with the matched
 * word marked in highlight yellow, as on the web.
 */
@Composable
private fun HighlightExcerpt(match: HighlightMatch) {
    val mark = highlightColor()
    val text = remember(match, mark) {
        val start = match.matchStart.coerceIn(0, match.text.length)
        val end = match.matchEnd.coerceIn(start, match.text.length)
        buildAnnotatedString {
            append(match.text.substring(0, start))
            withStyle(SpanStyle(background = mark)) { append(match.text.substring(start, end)) }
            append(match.text.substring(end))
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(start = TilePadding, end = TilePadding, top = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            if (match.isNote) Icons.Outlined.ChatBubbleOutline else Icons.Outlined.Highlight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 2.dp).size(14.dp),
        )
        Text(
            text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun TileText(text: String, endInset: Dp) {
    Text(
        text,
        style = MaterialTheme.typography.bodyLarge,
        maxLines = 4,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth().padding(TilePadding).padding(end = endInset),
    )
}

@Composable
private fun QuoteText(text: String) {
    Column(Modifier.fillMaxWidth().padding(TilePadding), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Icon(
            Icons.Filled.FormatQuote,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.outline,
            modifier = Modifier.size(18.dp),
        )
        Text(
            text,
            style = MaterialTheme.typography.bodyLarge,
            fontStyle = FontStyle.Italic,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun TileFooter(
    title: String,
    subtitle: String? = null,
    icon: ImageVector? = null,
    titleLines: Int = 1,
    done: Boolean = false,
    endInset: Dp = 0.dp,
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = TilePadding, vertical = 12.dp).padding(end = endInset),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleSmall, maxLines = titleLines, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) {
                Text(
                    subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (done) {
            Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
        }
    }
}

@Composable
private fun PricePill(text: String, modifier: Modifier = Modifier) {
    Surface(modifier = modifier, shape = CircleShape, color = Color.Black.copy(alpha = 0.6f), contentColor = Color.White) {
        Text(text, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
    }
}

@Composable
private fun TileImage(card: CardSummary, url: String?, contentScale: ContentScale = ContentScale.Crop) {
    var failed by remember(url) { mutableStateOf(false) }
    var loaded by remember(url) { mutableStateOf(false) }
    Box(
        Modifier
            .fillMaxWidth()
            .aspectRatio(CardGrid.tileImageRatio(card).toFloat())
            .background(MaterialTheme.colorScheme.surfaceContainerHighest),
        contentAlignment = Alignment.Center,
    ) {
        if (url == null || failed) {
            Icon(Icons.Outlined.Image, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            return@Box
        }
        val placeholder = card.placeholderUrl
        if (placeholder != null && !loaded) {
            AsyncImage(
                model = placeholder,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.matchParentSize().blur(12.dp),
            )
        }
        AsyncImage(
            model = ImageRequest.Builder(LocalPlatformContext.current).data(url).crossfade(true).build(),
            contentDescription = null,
            contentScale = contentScale,
            onSuccess = { loaded = true },
            onError = { failed = true },
            modifier = Modifier.matchParentSize(),
        )
    }
}

@Composable
private fun PlayBadge() {
    Surface(shape = CircleShape, color = Color.Black.copy(alpha = 0.45f), contentColor = Color.White) {
        Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.padding(10.dp).size(24.dp))
    }
}

@Composable
private fun PaletteStrip(colors: List<Color>) {
    Row(Modifier.fillMaxWidth().height(56.dp)) {
        colors.forEach { color -> Box(Modifier.weight(1f).fillMaxHeight().background(color)) }
    }
}

@Composable
private fun Waveform(seed: String) {
    val heights = remember(seed) { CardGrid.waveformHeights(seed) }
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Canvas(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = TilePadding)) {
        val bar = 2.dp.toPx()
        val gap = ((size.width - heights.size * bar) / (heights.size - 1)).coerceAtLeast(1f)
        val maxHeight = 40.dp.toPx()
        heights.forEachIndexed { index, fraction ->
            val height = fraction * maxHeight
            drawRoundRect(
                color = color,
                topLeft = Offset(index * (bar + gap), (size.height - height) / 2),
                size = Size(bar, height),
                cornerRadius = CornerRadius(bar / 2),
            )
        }
    }
}

/** The red heart on a favorite, on a small backdrop so it shows on any photo. */
@Composable
private fun FavoriteMark(modifier: Modifier = Modifier) {
    Surface(modifier = modifier, shape = CircleShape, color = MaterialTheme.colorScheme.surface, shadowElevation = 2.dp) {
        Icon(
            Icons.Filled.Favorite,
            contentDescription = null,
            tint = Color(0xFFEF4444),
            modifier = Modifier.padding(4.dp).size(16.dp),
        )
    }
}

@Composable
private fun SelectionMark(selected: Boolean, modifier: Modifier = Modifier) {
    Surface(modifier = modifier, shape = CircleShape, color = MaterialTheme.colorScheme.surface, shadowElevation = 2.dp) {
        Icon(
            if (selected) Icons.Filled.CheckCircle else Icons.Outlined.Circle,
            contentDescription = null,
            tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
            modifier = Modifier.size(24.dp),
        )
    }
}
