package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File

@Serializable
data class FavoritesSnapshot(val cards: List<Card> = emptyList()) {
    @Serializable
    data class Card(
        val id: String,
        val type: CardType,
        val title: String = "",
        val colors: List<String> = emptyList(),
        val image: String? = null,
    ) {
        companion object {
            fun from(summary: CardSummary): Pair<Card, String?>? {
                if (summary.archived || !CARD_ID.matches(summary.id)) return null
                val thumbnail = CardGrid.tileImageUrl(summary)?.takeIf { it.startsWith("https://") || it.startsWith("http://") }
                val colors = summary.colors.orEmpty()
                    .mapNotNull { PaletteEdit.storedHex(CardColor(it)) }
                    .take(MAX_COLORS)
                val card = Card(
                    id = summary.id,
                    type = summary.type,
                    title = title(summary),
                    colors = if (summary.type == CardType.Palette) colors else emptyList(),
                    image = thumbnail?.let { "${summary.id}-${Integer.toHexString(it.substringBefore('?').hashCode())}.jpg" },
                )
                return card to thumbnail
            }

            private fun title(summary: CardSummary): String {
                val words = when (summary.type) {
                    CardType.Text -> summary.previewText?.let(MarkdownBlocks::toPlainText) ?: summary.title
                    CardType.Quote -> summary.previewText ?: summary.title
                    CardType.Link -> summary.title.ifBlank { summary.url?.let(UrlHost::normalize)?.let(UrlHost::forDisplay).orEmpty() }
                    else -> summary.title.ifBlank { summary.fileName.orEmpty() }
                }
                return words.trim().take(MAX_TITLE)
            }
        }
    }

    companion object {
        const val LIMIT = 6
        const val MAX_COLORS = 5
        private const val MAX_TITLE = 200
        private const val FILE_NAME = "favorites.json"
        private val CARD_ID = Regex("[a-z0-9]{16,64}")
        private val json = Json { ignoreUnknownKeys = true }

        val filters = LibraryFilters(favoritesOnly = true)

        const val PAGE_SIZE = 100

        fun folder(filesDir: File): File = File(filesDir, "widgets")

        fun read(folder: File): FavoritesSnapshot =
            runCatching { json.decodeFromString(serializer(), File(folder, FILE_NAME).readText()) }
                .getOrDefault(FavoritesSnapshot())

        fun clear(folder: File): Boolean = folder.exists() && folder.deleteRecursively()
    }

    fun write(folder: File, images: Map<String, ByteArray>) {
        folder.mkdirs()
        for ((name, bytes) in images) writeAtomically(File(folder, name), bytes)
        writeAtomically(File(folder, FILE_NAME), json.encodeToString(serializer(), this).toByteArray())
        val kept = cards.mapNotNull(Card::image).toSet() + FILE_NAME
        folder.listFiles()?.filter { it.name !in kept }?.forEach(File::delete)
    }

    private fun writeAtomically(file: File, bytes: ByteArray) {
        val partial = File(file.parentFile, "${file.name}.partial")
        partial.writeBytes(bytes)
        if (!partial.renameTo(file)) {
            partial.delete()
            error("Couldn't save ${file.name}")
        }
    }
}
