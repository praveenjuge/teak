package com.praveenjuge.teak.feature.card

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.PreparedText
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.net.URI
import javax.inject.Inject

internal const val TEXT_PREVIEW_LIMIT = 512 * 1024

private val markdownExtensions = setOf("md", "mdx", "markdown")
private val textExtensions = setOf("json", "yaml", "yml", "toml", "csv", "xml", "txt")

/** The server's view of a text file (packages/shared/text/preparedText.ts), or null for a file that isn't shown as text. */
internal fun preparedView(card: Card): String? {
    val file = card.fileMetadata ?: return null
    if ((file.fileSize ?: 0.0) > TEXT_PREVIEW_LIMIT) return null
    val extension = file.fileName?.substringAfterLast('.', "")?.lowercase().orEmpty()
    return when {
        extension in markdownExtensions -> "markdown"
        file.language != null || file.mimeType?.startsWith("text/") == true || extension in textExtensions ->
            "code-${file.language ?: "plain"}"
        else -> null
    }
}

internal fun safeExternalUrl(value: String?): String? {
    val trimmed = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase()
    return trimmed.takeIf { (scheme == "http" || scheme == "https") && !uri.host.isNullOrEmpty() }
}

class CardFiles @Inject constructor(
    @ApplicationContext private val context: Context,
    private val client: OkHttpClient,
) {
    suspend fun fetchPrepared(url: String, view: String): PreparedText? = withContext(Dispatchers.IO) {
        runCatching {
            val prepared = PreparedText.url(url, view) ?: return@runCatching null
            open(prepared).use { response -> response.body?.string()?.let(PreparedText::parse) }
        }.getOrNull()
    }

    suspend fun shareableUri(url: String, fileName: String): Uri = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, SHARED_DIRECTORY)
        directory.deleteRecursively()
        directory.mkdirs()
        val file = File(directory, fileName)
        open(url).use { response ->
            val body = response.body ?: throw IOException("Empty response")
            file.outputStream().use { output -> body.byteStream().copyTo(output) }
        }
        FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    }

    suspend fun cachedDocument(url: String, cardId: String, extension: String): File = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, DOCUMENTS_DIRECTORY).apply { mkdirs() }
        val name = "${cardId.replace(unsafeNameCharacters, "_")}.$extension"
        val file = File(directory, name)
        if (file.length() > 0) return@withContext file
        directory.listFiles()?.forEach { it.delete() }
        val partial = File(directory, "$name.part")
        try {
            open(url).use { response ->
                val body = response.body ?: throw IOException("Empty response")
                partial.outputStream().use { output -> body.byteStream().copyTo(output) }
            }
            if (!partial.renameTo(file)) throw IOException("Couldn't keep the document")
        } finally {
            partial.delete()
        }
        file
    }

    fun contentUri(file: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)

    suspend fun saveToDownloads(url: String, fileName: String, mimeType: String?) = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, fileName)
            put(MediaStore.Downloads.MIME_TYPE, mimeType ?: mimeTypeFor(fileName))
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("Couldn't create the download")
        var committed = false
        try {
            open(url).use { response ->
                val body = response.body ?: throw IOException("Empty response")
                val output = resolver.openOutputStream(item) ?: throw IOException("Couldn't write the download")
                output.use { body.byteStream().copyTo(it) }
            }
            resolver.update(item, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            committed = true
        } finally {
            if (!committed) resolver.delete(item, null, null)
        }
    }

    private fun open(url: String): Response {
        val response = client.newCall(Request.Builder().url(url).build()).execute()
        if (!response.isSuccessful) {
            response.close()
            throw IOException("HTTP ${response.code}")
        }
        return response
    }

    private companion object {
        const val SHARED_DIRECTORY = "shared"
        const val DOCUMENTS_DIRECTORY = "documents"
        val unsafeNameCharacters = Regex("[^A-Za-z0-9_-]")
    }
}

internal fun mimeTypeFor(fileName: String): String {
    val extension = fileName.substringAfterLast('.', "").lowercase()
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
}
