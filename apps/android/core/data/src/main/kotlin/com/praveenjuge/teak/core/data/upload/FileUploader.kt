package com.praveenjuge.teak.core.data.upload

import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.isRetryable
import com.praveenjuge.teak.core.data.api.send
import com.praveenjuge.teak.core.data.repository.CARD_SOURCE
import com.praveenjuge.teak.core.data.repository.clientFor
import com.praveenjuge.teak.core.model.MAX_FILE_SIZE
import com.praveenjuge.teak.core.model.UiText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import java.io.File
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

data class StagedFile(
    val path: String,
    val fileName: String,
    val mimeType: String,
    val size: Long,
    val metadata: Map<String, Double> = emptyMap(),
    /** The card's `source`: the app's own, or the share sheet's. */
    val source: String = CARD_SOURCE,
)

@Singleton
class FileUploader @Inject constructor(
    private val api: TeakApi,
    private val httpClient: OkHttpClient,
) {
    /** Returns the new card's ID. Throws [TeakException] with the server's code on failure. */
    suspend fun upload(file: StagedFile, onProgress: (Float) -> Unit = {}): String {
        if (file.size > MAX_FILE_SIZE) {
            throw TeakException(TeakException.FILE_TOO_LARGE, "File is too large. Maximum file size is 100MB.")
        }
        val client = clientFor(file.source)
        val prepared = try {
            api.send(V1.createUpload(file.fileName, file.size, file.mimeType, client))
        } catch (e: TeakException) {
            throw if (e.isRetryable || e.code?.let(TeakException::textFor) != null) e else prepareFailed(e.code)
        }
        onProgress(0.05f)

        val etag = put(prepared.uploadUrl, File(file.path), file.mimeType) { sent -> onProgress(0.05f + 0.9f * sent) }

        val body = buildJsonObject {
            put("fileKey", prepared.fileKey)
            put("fileName", file.fileName)
            put("fileSize", file.size)
            put("mimeType", file.mimeType)
            put("source", file.source)
            etag?.let { put("fileEtag", it) }
        }
        val cardId = try {
            api.send(V1.createCard(body, client))
        } catch (e: TeakException) {
            throw if (e.isRetryable || e.code?.let(TeakException::textFor) != null) e else createFailed(e.code)
        }
        onProgress(1f)
        return cardId.ifEmpty { throw createFailed(null) }
    }

    private suspend fun put(url: String, file: File, mimeType: String, onProgress: (Float) -> Unit): String? =
        withContext(Dispatchers.IO) {
            for (attempt in 1..MAX_ATTEMPTS) {
                val request = Request.Builder()
                    .url(url)
                    .header("Content-Type", mimeType)
                    .put(ProgressBody(file, mimeType.toMediaTypeOrNull(), onProgress))
                    .build()
                try {
                    httpClient.newCall(request).execute().use { response ->
                        if (response.isSuccessful) return@withContext response.header("ETag")
                        if (attempt >= MAX_ATTEMPTS || response.code !in RETRYABLE) {
                            throw TeakException(
                                null,
                                "Upload failed with status ${response.code}",
                                text = UiText.of("native.errors.uploadStatus", response.code.toString()),
                            )
                        }
                    }
                } catch (e: IOException) {
                    if (attempt >= MAX_ATTEMPTS) throw TeakException(TeakException.OFFLINE, "Check your connection and try again.", e)
                }
                delay(RETRY_DELAYS_MS[attempt - 1])
            }
            error("Every attempt either returns or throws")
        }

    private fun prepareFailed(code: String?) =
        TeakException(code, "Failed to prepare upload", text = code?.let(TeakException::textFor) ?: UiText.of("native.errors.prepareUpload"))

    private fun createFailed(code: String?) =
        TeakException(code, "Failed to create card", text = code?.let(TeakException::textFor) ?: UiText.of("native.errors.createCard"))

    private class ProgressBody(
        private val file: File,
        private val type: MediaType?,
        private val onProgress: (Float) -> Unit,
    ) : RequestBody() {
        override fun contentType() = type
        override fun contentLength() = file.length()
        override fun writeTo(sink: BufferedSink) {
            val total = file.length().coerceAtLeast(1)
            var sent = 0L
            file.source().use { source ->
                while (true) {
                    val read = source.read(sink.buffer, CHUNK)
                    if (read == -1L) break
                    sink.flush()
                    sent += read
                    onProgress(sent.toFloat() / total)
                }
            }
        }
    }

    private companion object {
        const val MAX_ATTEMPTS = 3
        const val CHUNK = 64 * 1024L
        val RETRY_DELAYS_MS = listOf(300L, 900L)
        val RETRYABLE = setOf(408, 429) + (500..599)
    }
}
