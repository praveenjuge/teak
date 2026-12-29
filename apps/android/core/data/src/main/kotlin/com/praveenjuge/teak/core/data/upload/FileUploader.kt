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
import com.praveenjuge.teak.core.model.MULTIPART_UPLOAD_THRESHOLD
import com.praveenjuge.teak.core.model.UiText
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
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
import okio.buffer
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
 * makes it or says why not. A large file goes up in parts, a few at a time, and trying again sends only
 * what's missing.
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
        val sent = if (file.size < MULTIPART_UPLOAD_THRESHOLD) sendWhole(file, client, onProgress) else sendInParts(file, client, onProgress)
        val cardId = sent.cardId ?: makeCard(file, sent, client)
        onProgress(1f)
        return cardId.ifEmpty { throw createFailed(null) }
    }

    private suspend fun sendWhole(file: StagedFile, client: String, onProgress: (Float) -> Unit): Sent {
        val prepared = preparing {
            api.send(V1.createUpload(file.fileName, file.size, file.mimeType, V1Wire.UploadCard(saveId = file.saveId), client))
        }
        // An earlier try already made the card, and only its answer was lost.
        if (prepared.cardId != null) return Sent(prepared.fileKey, null, prepared.cardId)
        val progress = Progress(file.size, 1, onProgress)
        val stored = put(prepared.uploadUrl, file, 0, file.size) { progress.sent(0, it) }
        return Sent(prepared.fileKey, stored.etag, stored.cardId)
    }

    private suspend fun sendInParts(file: StagedFile, client: String, onProgress: (Float) -> Unit): Sent {
        val session = preparing {
            val body = V1Wire.PrepareMultipartUploadBody(
                fileName = file.fileName,
                fileSize = file.size.toDouble(),
                fileLastModified = File(file.path).lastModified().toDouble(),
                fileType = file.mimeType,
                card = V1Wire.UploadCard(saveId = file.saveId),
            )
            api.send(V1.prepareMultipartUpload(body, client))
        }
        if (session.cardId != null) return Sent(session.uploadKey, null, session.cardId)
        val left = session.partUrls.sumOf { partSize(file, session, it) }
        val progress = Progress(file.size, session.partUrls.size, onProgress, before = file.size - left)
        val sending = Semaphore(PARTS_AT_ONCE)
        coroutineScope {
            session.partUrls.forEachIndexed { index, part ->
                launch {
                    val size = partSize(file, session, part)
                    val stored = sending.withPermit {
                        put(part.uploadUrl, file, (part.partNumber - 1) * session.partSize, size) { progress.sent(index, it) }
                    }
                    val etag = stored.etag ?: throw prepareFailed(null)
                    api.send(V1.recordMultipartPart(session.sessionId, V1Wire.RecordMultipartPartBody(part.partNumber, etag, size.toDouble())))
                }
            }
        }
        val done = api.send(V1.completeMultipartUpload(session.sessionId, client))
        return Sent(done.uploadKey, done.etag, done.cardId)
    }

    private fun partSize(
        file: StagedFile,
        session: V1Wire.PrepareMultipartUploadAnswer,
        part: V1Wire.PrepareMultipartUploadAnswer.PartUrl,
    ) = minOf(session.partSize, file.size - (part.partNumber - 1) * session.partSize)

    private suspend fun <T> preparing(send: suspend () -> T): T = try {
        send()
    } catch (e: TeakException) {
        throw if (e.isRetryable || e.code?.let(TeakException::textFor) != null) e else prepareFailed(e.code)
    }

    private suspend fun makeCard(file: StagedFile, sent: Sent, client: String): String {
        val body = V1Wire.CreateCardRequest(
            fileKey = sent.key,
            fileName = file.fileName,
            fileSize = file.size.toDouble(),
            mimeType = file.mimeType,
            source = file.source,
            fileEtag = sent.etag,
        )
        return try {
            api.send(V1.createCard(body, client))
        } catch (e: TeakException) {
            throw if (e.isRetryable || e.code?.let(TeakException::textFor) != null) e else createFailed(e.code)
        }
    }

    /** Sends [count] bytes of the file from [offset], telling [onSent] how many of them are out. */
    private suspend fun put(url: String, file: StagedFile, offset: Long, count: Long, onSent: (Long) -> Unit): Stored =
        withContext(Dispatchers.IO) {
            for (attempt in 1..MAX_ATTEMPTS) {
                val request = Request.Builder()
                    .url(url)
                    .header("Content-Type", file.mimeType)
                    .put(ProgressBody(File(file.path), offset, count, file.mimeType.toMediaTypeOrNull(), onSent))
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

    /** A file that is in, and the card Teak made from it, if it has. */
    private class Sent(val key: String, val etag: String?, val cardId: String?)

    /** How much of the file is out, over all of its parts. */
    private class Progress(private val size: Long, parts: Int, private val onProgress: (Float) -> Unit, private val before: Long = 0) {
        private val sent = LongArray(parts)

        init {
            onProgress(0.05f)
        }

        @Synchronized
        fun sent(part: Int, bytes: Long) {
            sent[part] = bytes
            onProgress(0.05f + 0.9f * (before + sent.sum()) / size.coerceAtLeast(1))
        }
    }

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
        private val offset: Long,
        private val count: Long,
        private val type: MediaType?,
        private val onSent: (Long) -> Unit,
    ) : RequestBody() {
        override fun contentType() = type
        override fun contentLength() = count
        override fun writeTo(sink: BufferedSink) {
            var sent = 0L
            file.source().buffer().use { source ->
                source.skip(offset)
                while (sent < count) {
                    val read = source.read(sink.buffer, minOf(CHUNK, count - sent))
                    if (read == -1L) break
                    sink.flush()
                    sent += read
                    onSent(sent)
                }
            }
        }
    }

    private companion object {
        const val MAX_ATTEMPTS = 3
        const val PARTS_AT_ONCE = 3

        /** An upload's answer waits up to 25 seconds for its card. */
        const val ANSWER_TIMEOUT_MS = 60_000L
        const val CHUNK = 64 * 1024L
        val RETRY_DELAYS_MS = listOf(300L, 900L)
        val RETRYABLE = setOf(408, 429) + (500..599)
    }
}
