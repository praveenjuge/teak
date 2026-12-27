package com.praveenjuge.teak.core.data.upload

import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.isRetryable
import com.praveenjuge.teak.core.data.api.send
import com.praveenjuge.teak.core.data.api.teakJson
import com.praveenjuge.teak.core.data.repository.CARD_SOURCE
import com.praveenjuge.teak.core.data.repository.clientFor
import com.praveenjuge.teak.core.model.MAX_FILE_SIZE
import com.praveenjuge.teak.core.model.UiText
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import okio.source
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

data class StagedFile(
    val path: String,
    val fileName: String,
    val mimeType: String,
    val size: Long,
    val metadata: Map<String, Double> = emptyMap(),
    val source: String = CARD_SOURCE,
    /** The same for every try of one upload, so trying again never makes a second card. */
    val saveId: String? = null,
)

/**
 * Saves a file as a card: `POST /v1/uploads` says where to put it, and Teak makes the card as the file
 * lands, even if the app stops there. The upload's answer names the card; without one, `POST /v1/cards`
 * makes it or says why not.
 */
@Singleton
class FileUploader @Inject constructor(
    private val api: TeakApi,
    httpClient: OkHttpClient,
) {
    private val storage = httpClient.newBuilder().readTimeout(ANSWER_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()

    suspend fun upload(file: StagedFile, onProgress: (Float) -> Unit = {}): String {
        if (file.size > MAX_FILE_SIZE) {
            throw TeakException(TeakException.FILE_TOO_LARGE, "File is too large. Maximum file size is 100MB.")
        }
        val client = clientFor(file.source)
        val prepared = try {
            api.send(V1.createUpload(file.fileName, file.size, file.mimeType, V1Wire.UploadCard(saveId = file.saveId), client))
        } catch (e: TeakException) {
            throw if (e.isRetryable || e.code?.let(TeakException::textFor) != null) e else prepareFailed(e.code)
        }
        // An earlier try already made the card, and only its answer was lost.
        prepared.cardId?.let { cardId ->
            onProgress(1f)
            return cardId
        }
        onProgress(0.05f)

        val stored = put(prepared.uploadUrl, File(file.path), file.mimeType) { sent -> onProgress(0.05f + 0.9f * sent) }
        stored.cardId?.let { cardId ->
            onProgress(1f)
            return cardId
        }

        val body = V1Wire.CreateCardRequest(
            fileKey = prepared.fileKey,
            fileName = file.fileName,
            fileSize = file.size.toDouble(),
            mimeType = file.mimeType,
            source = file.source,
            fileEtag = stored.etag,
        )
        val cardId = try {
            api.send(V1.createCard(body, client))
        } catch (e: TeakException) {
            throw if (e.isRetryable || e.code?.let(TeakException::textFor) != null) e else createFailed(e.code)
        }
        onProgress(1f)
        return cardId.ifEmpty { throw createFailed(null) }
    }

    private suspend fun put(url: String, file: File, mimeType: String, onProgress: (Float) -> Unit): Stored =
        withContext(Dispatchers.IO) {
            for (attempt in 1..MAX_ATTEMPTS) {
                val request = Request.Builder()
                    .url(url)
                    .header("Content-Type", mimeType)
                    .put(ProgressBody(file, mimeType.toMediaTypeOrNull(), onProgress))
                    .build()
                try {
                    storage.newCall(request).execute().use { response ->
                        if (response.isSuccessful) return@withContext Stored(response.header("ETag"), madeCard(response))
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

    /** The card named in an upload's answer. The file is in either way, so an answer that can't be read names none. */
    private fun madeCard(response: Response): String? = try {
        response.body?.string()?.let { teakJson.decodeFromString<UploadAnswer>(it).data?.cardId }
    } catch (_: IOException) {
        null
    } catch (_: SerializationException) {
        null
    }

    private class Stored(val etag: String?, val cardId: String?)

    @Serializable
    private data class UploadAnswer(val data: Data? = null) {
        @Serializable
        data class Data(val cardId: String? = null)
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

        /** An upload's answer waits up to 25 seconds for its card. */
        const val ANSWER_TIMEOUT_MS = 60_000L
        const val CHUNK = 64 * 1024L
        val RETRY_DELAYS_MS = listOf(300L, 900L)
        val RETRYABLE = setOf(408, 429) + (500..599)
    }
}
