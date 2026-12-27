package com.praveenjuge.teak.core.data

import android.content.Context
import com.praveenjuge.teak.core.data.api.teakJson
import com.praveenjuge.teak.core.data.auth.Clock
import com.praveenjuge.teak.core.data.auth.SessionManager
import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.model.ServedLists
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** Keeps the lists the backend serves on the device, and asks for new ones while someone signed in uses the app. */
@Singleton
class ServedListsStore @Inject constructor(
    @ApplicationContext context: Context,
    private val config: TeakConfig,
    private val client: OkHttpClient,
    private val clock: Clock,
    private val device: DeviceState,
    private val sessions: SessionManager,
) {
    @Serializable
    internal data class Saved(
        val url: String,
        val nextCheckAt: Long,
        val etag: String? = null,
        val lists: ServedLists? = null,
    )

    private val file = File(context.noBackupFilesDir, FILE_NAME)
    private val url get() = "${config.appApiUrl}/client-lists/v1.json"

    suspend fun start() {
        saved()?.lists?.let(ServedLists::use)
        combine(device.foreground, sessions.state) { foreground, session -> foreground && session is SessionState.SignedIn }
            .distinctUntilChanged()
            .collectLatest { inUse ->
                if (!inUse) return@collectLatest
                // The library has the connection to itself first.
                delay(SETTLE_MS)
                catchingFailures { refresh() }
            }
    }

    /** Asks the backend for its lists when the ones here are old. A failure leaves the lists in use as they are. */
    internal suspend fun refresh() = withContext(Dispatchers.IO) {
        val saved = saved()
        val now = clock.now()
        // A clock set back would otherwise put the next check out of reach.
        if (saved != null && saved.nextCheckAt > now && saved.nextCheckAt <= now + FRESH_FOR_MS) return@withContext
        val answer = catchingFailures { fetch(saved, now) }.getOrNull()
        if (answer?.lists != null) ServedLists.use(answer.lists)
        save(answer ?: (saved ?: Saved(url, now)).copy(nextCheckAt = now + RETRY_AFTER_MS))
    }

    /** Null for a refusal, or an answer this version can't read. */
    private fun fetch(saved: Saved?, now: Long): Saved? {
        val request = Request.Builder().url(url).header("Accept", "application/json")
            .apply { if (saved?.lists != null && saved.etag != null) header("If-None-Match", saved.etag) }
            .build()
        return client.newCall(request).execute().use { response ->
            when (response.code) {
                304 -> saved?.copy(nextCheckAt = now + FRESH_FOR_MS)
                200 -> Saved(
                    url = url,
                    nextCheckAt = now + FRESH_FOR_MS,
                    etag = response.header("ETag"),
                    lists = teakJson.decodeFromString(ServedLists.serializer(), response.body?.string().orEmpty()),
                )
                else -> null
            }
        }
    }

    /** What was read from this backend; a debug build can point at another one. */
    internal suspend fun saved(): Saved? = withContext(Dispatchers.IO) {
        if (!file.exists()) return@withContext null
        catchingFailures { teakJson.decodeFromString(Saved.serializer(), file.readText()) }.getOrNull()?.takeIf { it.url == url }
    }

    /** Written to a copy first, so a crash mid-write leaves the old lists whole. */
    private fun save(saved: Saved) {
        val partial = File(file.parentFile, "$FILE_NAME.part")
        partial.writeText(teakJson.encodeToString(Saved.serializer(), saved))
        if (!partial.renameTo(file)) throw IOException("Couldn't keep the lists")
    }

    internal companion object {
        const val FILE_NAME = "served-lists.json"
        const val FRESH_FOR_MS = 6 * 60 * 60 * 1000L
        const val RETRY_AFTER_MS = 15 * 60 * 1000L
        private const val SETTLE_MS = 3_000L
    }
}
