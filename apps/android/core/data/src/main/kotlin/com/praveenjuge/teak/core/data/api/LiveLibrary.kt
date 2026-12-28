package com.praveenjuge.teak.core.data.api

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * What the account's vault says right after writes commit, from this device or anywhere else (`LibraryChange` in
 * packages/api/src/live.ts). [tables] are the other tables written, by name. With [resync] anything may have
 * changed: it is the first change of every connection. [cards] are the changed cards as `getCard` answers them, those
 * that fit: a card left out is to be read.
 */
@Serializable
internal data class LibraryChange(
    val cardIds: List<String> = emptyList(),
    val tables: List<String> = emptyList(),
    val resync: Boolean = false,
    val cards: List<JsonObject> = emptyList(),
)

/**
 * What a live view shows, by the request it reads: which changes make it read again. Apple's `LiveScope` does the
 * same; packages/shared/__tests__/fixtures/liveChanges.json checks both.
 */
internal class LiveScope(path: String, private val query: List<Pair<String, String>> = emptyList()) {
    private val parts = path.split('/').filter { it.isNotEmpty() }.drop(1)
    private val root = parts.firstOrNull()
    private val isCardList = parts == listOf("cards")
    private val cardId = parts.getOrNull(1)?.takeIf { root == "cards" && it !in CARD_COLLECTIONS }

    /**
     * The least time between two reads that changes cause: a card being processed changes several times a second,
     * and counts matter less than cards.
     */
    val paceMs: Long = if (root == "cards") 1_000 else 3_000

    fun shows(change: LibraryChange): Boolean =
        root != "auth" && (change.resync || change.tables.any(::showsTable) || showsCards(change.cardIds))

    /** The answer to this view's read that [change] already brings, when it shows one whole card. */
    fun answerIn(change: LibraryChange): JsonObject? =
        if (cardId == null || parts.size != 2) null else change.cards.firstOrNull { it.string("id") == cardId }

    private fun showsTable(table: String): Boolean = when (table) {
        "card_links" -> parts.last() == "backlinks" || parts.last() == "link-targets"
        "card_opens" -> isCardList && ("sort" to "opened") in query
        "folder_cards" -> root == "folders" || isCardList || (cardId != null && parts.size == 2)
        "folders" -> root == "folders" || isCardList
        "tag_operations" -> root == "tags"
        else -> table !in NOT_SHOWN
    }

    private fun showsCards(ids: List<String>): Boolean = when {
        cardId != null -> cardId in ids
        parts == listOf("cards", "link-targets") -> query.any { (name, value) -> name == "id" && value in ids }
        else -> ids.isNotEmpty()
    }

    private companion object {
        /** The names after `/v1/cards/` that aren't a card's id. */
        val CARD_COLLECTIONS = setOf("hidden", "link-suggestions", "link-targets")

        /** Tables no view in this app shows. */
        val NOT_SHOWN = setOf("export_jobs", "folder_rule_runs", "highlights", "import_jobs", "link_paste_jobs")
    }
}

/** One connection to the account's vault at `/app/live`, which speaks effect/rpc's JSON frames. */
internal class LiveLibrary(
    root: HttpUrl,
    private val http: OkHttpClient,
    private val pingMs: Long = PING_MS,
) {
    private val url = root.newBuilder().addPathSegments("app/live").build()

    @Serializable
    private class Frame(@SerialName("_tag") val tag: String = "", val values: List<LibraryChange> = emptyList())

    /** Passes on each change until the connection ends, goes quiet or the caller is cancelled. */
    suspend fun follow(token: String, onChange: (LibraryChange) -> Unit) {
        val heard = Channel<Unit>(1, BufferOverflow.DROP_OLDEST)
        val request = Request.Builder().url(url).header("Sec-WebSocket-Protocol", "teak-live, teak-auth.$token").build()
        val socket = http.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(WATCH)
                    heard.trySend(Unit)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    heard.trySend(Unit)
                    val frame = runCatching { teakJson.decodeFromString<Frame>(text) }.getOrNull() ?: return
                    if (frame.tag == "Exit") heard.close()
                    frame.values.forEach(onChange)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                    heard.close()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    heard.close()
                }
            },
        )
        try {
            coroutineScope {
                val pings = launch {
                    while (true) {
                        delay(pingMs)
                        socket.send(PING)
                    }
                }
                while (withTimeoutOrNull(pingMs * 2) { heard.receiveCatching().isSuccess } == true) Unit
                pings.cancel()
            }
        } finally {
            socket.cancel()
        }
    }

    companion object {
        const val PING_MS = 25_000L

        /** The vault's runtime answers this exact text without waking the vault. */
        const val PING = """{"_tag":"Ping"}"""
        private const val WATCH = """{"_tag":"Request","id":"1","tag":"WatchLibrary","payload":{"cards":true},"headers":[]}"""
    }
}
