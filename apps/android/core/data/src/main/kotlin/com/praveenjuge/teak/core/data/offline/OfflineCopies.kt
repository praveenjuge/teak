package com.praveenjuge.teak.core.data.offline

import android.content.Context
import com.praveenjuge.teak.core.data.auth.SessionManager
import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.data.api.teakJson
import com.praveenjuge.teak.core.data.di.ApplicationScope
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardSheet
import com.praveenjuge.teak.core.model.CardType
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

interface OfflineCopies {
    val kept: StateFlow<Set<String>>

    val changes: StateFlow<Long>

    suspend fun keep(card: Card)

    suspend fun remove(id: String)

    suspend fun card(id: String): Card?

    suspend fun update(card: Card)

    suspend fun edit(id: String, change: (Card) -> Card)

    fun file(id: String): File?

    suspend fun clear()
}

@Singleton
class DiskOfflineCopies @Inject constructor(
    @ApplicationContext context: Context,
    private val client: OkHttpClient,
    private val sessions: SessionManager,
    @ApplicationScope private val scope: CoroutineScope,
) : OfflineCopies {
    // Under files/, which backup_rules.xml and data_extraction_rules.xml keep off backups, so a PDF here can still
    // be shared through the FileProvider.
    private val root = File(context.filesDir, DIRECTORY)

    private val mutex = Mutex()

    @Volatile private var clears = 0

    private val claimedBy = MutableStateFlow<String?>(null)

    private val _kept = MutableStateFlow<Set<String>>(emptySet())
    override val kept: StateFlow<Set<String>> = _kept.asStateFlow()

    private val _changes = MutableStateFlow(0L)
    override val changes: StateFlow<Long> = _changes.asStateFlow()

    init {
        val startedAt = System.currentTimeMillis()
        scope.launch(Dispatchers.IO) {
            mutex.withLock {
                root.listFiles().orEmpty()
                    .filter { it.name.startsWith(STAGING_PREFIX) && it.lastModified() < startedAt }
                    .forEach { it.deleteRecursively() }
            }
        }
        scope.launch {
            sessions.state.collect { state ->
                when (state) {
                    SessionState.SignedOut -> clear()
                    is SessionState.SignedIn -> claim(state.user.id)
                    SessionState.Loading -> Unit
                }
            }
        }
    }

    private suspend fun claim(userId: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            val owner = File(root, OWNER_FILE)
            val keptBy = owner.takeIf { it.exists() }?.readText()
            if (keptBy != null && keptBy != userId) {
                root.deleteRecursively()
                clears += 1
            }
            root.mkdirs()
            owner.writeText(userId)
            _kept.value = root.listFiles().orEmpty().filter { File(it, CARD_FILE).exists() }.map { it.name }.toSet()
            claimedBy.value = userId
            _changes.value += 1
        }
    }

    private fun owned(): Boolean = owned(sessions.state.value, claimedBy.value)

    private fun owned(session: SessionState, claimed: String?): Boolean {
        val user = (session as? SessionState.SignedIn)?.user?.id
        return user != null && user == claimed
    }

    override suspend fun keep(card: Card) = withContext(Dispatchers.IO) {
        if (!owned()) throw IOException("The signed-in account hasn't claimed its offline copies yet")
        val started = clears
        val staging = File(root, STAGING_PREFIX + UUID.randomUUID()).apply { mkdirs() }
        try {
            keptSource(card)?.let { url -> download(url, File(staging, DATA_FILE)) }
            writeSource(staging, keptSource(card))
            writeCard(staging, card)
            mutex.withLock {
                if (clears != started) throw IOException("The account's copies were cleared while keeping the card")
                val directory = directory(card.id)
                directory.deleteRecursively()
                if (!staging.renameTo(directory)) throw IOException("Couldn't keep the card")
                _kept.value += card.id
                _changes.value += 1
            }
        } finally {
            staging.deleteRecursively()
        }
    }

    override suspend fun remove(id: String) = withContext(Dispatchers.IO) {
        mutex.withLock {
            directory(id).deleteRecursively()
            _kept.value -= id
            _changes.value += 1
        }
    }

    override suspend fun card(id: String): Card? = withContext(Dispatchers.IO) {
        val claimed = owned() || withTimeoutOrNull(CLAIM_WAIT_MS) {
            combine(sessions.state, claimedBy, ::owned).first { it }
        } != null
        if (claimed) read(directory(id)) else null
    }

    override suspend fun update(card: Card) {
        if (!owned() || card.id !in _kept.value) return
        val start = withContext(Dispatchers.IO) {
            mutex.withLock {
                val directory = directory(card.id)
                if (read(directory) == null) return@withLock false
                writeCard(directory, card)
                downloadedSource(directory) != keptSource(card)?.withoutQuery() && replacing.add(card.id)
            }
        }
        if (start) scope.launch(Dispatchers.IO) { replaceUntilCurrent(card.id) }
    }

    private val replacing = mutableSetOf<String>()

    private suspend fun replaceUntilCurrent(id: String) {
        var released = false
        try {
            var wanted = mutex.withLock { currentSource(id).also { if (it == null) released = replacing.remove(id) } }
            while (wanted != null) {
                val replaced = replaceFile(id, wanted.link)
                wanted = mutex.withLock {
                    val next = currentSource(id)?.takeIf { replaced && downloadedSource(directory(id)) != it.link?.withoutQuery() }
                    if (next == null) released = replacing.remove(id)
                    next
                }
            }
        } catch (_: IOException) {
        } finally {
            if (!released) withContext(NonCancellable) { mutex.withLock { replacing.remove(id) } }
        }
    }

    private class Source(val link: String?)

    private fun currentSource(id: String): Source? =
        if (id in _kept.value) read(directory(id))?.let { Source(keptSource(it)) } else null

    private suspend fun replaceFile(id: String, source: String?): Boolean {
        val started = clears
        val staging = File(root, STAGING_PREFIX + UUID.randomUUID()).apply { mkdirs() }
        return try {
            val downloaded = source?.let { File(staging, DATA_FILE).also { file -> download(it, file) } }
            mutex.withLock {
                val directory = directory(id)
                if (clears != started || id !in _kept.value || read(directory)?.let(::keptSource)?.withoutQuery() != source?.withoutQuery()) {
                    return@withLock clears == started
                }
                val target = File(directory, DATA_FILE)
                if (downloaded == null) target.delete() else if (!downloaded.renameTo(target)) return@withLock false
                writeSource(directory, source)
                _changes.value += 1
                true
            }
        } catch (_: IOException) {
            false
        } catch (_: IllegalArgumentException) {
            false
        } finally {
            staging.deleteRecursively()
        }
    }

    override suspend fun edit(id: String, change: (Card) -> Card) {
        if (!owned() || id !in _kept.value) return
        withContext(Dispatchers.IO) {
            mutex.withLock {
                val directory = directory(id)
                read(directory)?.let { writeCard(directory, change(it)) }
            }
        }
    }

    override fun file(id: String): File? =
        File(directory(id), DATA_FILE).takeIf { owned() && id in _kept.value && it.length() > 0 }

    override suspend fun clear() = withContext(Dispatchers.IO) {
        mutex.withLock {
            root.deleteRecursively()
            _kept.value = emptySet()
            clears += 1
            claimedBy.value = null
            _changes.value += 1
        }
    }

    private fun directory(id: String) = File(root, id.replace(unsafeNameCharacters, "_"))

    private fun read(directory: File): Card? {
        val saved = File(directory, CARD_FILE)
        if (!saved.exists()) return null
        return runCatching { teakJson.decodeFromString(Card.serializer(), saved.readText()) }.getOrNull()
    }

    private fun downloadedSource(directory: File): String? {
        val saved = File(directory, SOURCE_FILE)
        return if (saved.exists()) saved.readText().ifEmpty { null } else read(directory)?.let(::keptSource)?.withoutQuery()
    }

    private fun writeSource(directory: File, source: String?) {
        File(directory, SOURCE_FILE).writeText(source?.withoutQuery().orEmpty())
    }

    /** Written to a copy first, so a crash mid-write leaves the old card whole. */
    private fun writeCard(directory: File, card: Card) {
        val partial = File(directory, "$CARD_FILE.part")
        partial.writeText(teakJson.encodeToString(Card.serializer(), card))
        if (!partial.renameTo(File(directory, CARD_FILE))) throw IOException("Couldn't keep the card")
    }

    private fun download(url: String, target: File) {
        val partial = File(target.parentFile, "${target.name}.part")
        client.newCall(Request.Builder().url(url).build()).execute().use { response ->
            if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
            val body = response.body ?: throw IOException("Empty response")
            partial.outputStream().use { output -> body.byteStream().copyTo(output) }
        }
        if (!partial.renameTo(target)) throw IOException("Couldn't keep the file")
    }

    private fun keptSource(card: Card): String? =
        if (card.type == CardType.Image) CardSheet.imagePrimaryUrl(card) else card.fileUrl

    private fun String.withoutQuery(): String = substringBefore('?')

    private companion object {
        const val DIRECTORY = "offline"
        const val CARD_FILE = "card.json"
        const val DATA_FILE = "file"
        const val SOURCE_FILE = "source"
        const val OWNER_FILE = "owner"
        const val STAGING_PREFIX = ".keeping-"
        const val CLAIM_WAIT_MS = 3_000L
        val unsafeNameCharacters = Regex("[^A-Za-z0-9_-]")
    }
}
