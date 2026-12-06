package com.praveenjuge.teak.core.data

import com.praveenjuge.teak.core.data.auth.AuthSession
import com.praveenjuge.teak.core.data.auth.PendingSignIn
import com.praveenjuge.teak.core.data.auth.SessionStore
import com.praveenjuge.teak.core.data.auth.SessionUser
import com.praveenjuge.teak.core.data.api.HttpTeakApi
import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.api.V1Request
import com.praveenjuge.teak.core.data.api.offlineException
import com.praveenjuge.teak.core.data.offline.OfflineCopies
import com.praveenjuge.teak.core.data.offline.Outbox
import com.praveenjuge.teak.core.data.offline.OutboxItem
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardFieldChange
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.util.Base64

/** `/v1` without a server: each call is recorded, and answered by [responses], by the call's `operationId`. */
class FakeTeakApi : TeakApi {
    val calls = mutableListOf<V1Request>()
    val responses = mutableMapOf<String, (V1Request) -> JsonElement>()

    /** Writes fail as they do offline. */
    var offline = false

    /** The device is online, but each call's connection drops before the reply comes. */
    var dropsMidCall = false

    /** Reads fail as they do offline, too. */
    var readsOffline = false

    override fun subscribe(request: V1Request): Flow<Result<JsonElement>> {
        calls += request
        if (readsOffline) return flowOf(Result.failure(offlineException()))
        return flowOf(
            try {
                Result.success(responses[request.operation]?.invoke(request) ?: JsonNull)
            } catch (e: TeakException) {
                Result.failure(e)
            },
        )
    }

    override suspend fun write(request: V1Request): JsonElement {
        if (offline || dropsMidCall) throw offlineException()
        calls += request
        return responses[request.operation]?.invoke(request) ?: JsonNull
    }

    override val isConnected: Flow<Boolean> = MutableStateFlow(true)

    override val connectedNow: Boolean get() = !offline

    /** Whether calls are signed in as the account. */
    var authenticated = true
    override val authenticatedNow: Boolean get() = authenticated
}

/** The value of query parameter [name], or null. */
fun V1Request.param(name: String): String? = query.firstOrNull { it.first == name }?.second

/** Every value of query parameter [name]. */
fun V1Request.params(name: String): List<String> = query.filter { it.first == name }.map { it.second }

/** The JSON body as an object; empty when there's none. */
val V1Request.json: JsonObject get() = body as? JsonObject ?: JsonObject(emptyMap())

/** `/v1`'s 404, as [HttpTeakApi] reports it. */
fun notFound() = HttpTeakApi.failure(404, """{"code":"NOT_FOUND","error":"Card not found"}""")

class InMemorySessionStore : SessionStore {
    var session: AuthSession? = null
    var pending: PendingSignIn? = null
    override suspend fun loadSession() = session
    override suspend fun saveSession(session: AuthSession) {
        this.session = session
    }
    override suspend fun clearSession() {
        // The real store suspends here (it moves to the IO dispatcher), so a cancelled caller stops before clearing.
        yield()
        session = null
    }
    override suspend fun loadPending() = pending
    override suspend fun savePending(pending: PendingSignIn) {
        this.pending = pending
    }
    override suspend fun clearPending() {
        pending = null
    }
}

object Tokens {
    private val encoder = Base64.getUrlEncoder().withoutPadding()

    fun jwt(clientId: String, sub: String, sid: String, exp: Long): String {
        val header = encoder.encodeToString("""{"alg":"none"}""".toByteArray())
        val payload = encoder.encodeToString(
            """{"iss":"https://api.workos.com/user_management/$clientId","sub":"$sub","sid":"$sid","exp":$exp}""".toByteArray(),
        )
        return "$header.$payload.sig"
    }

    fun session(
        clientId: String = "client_1",
        userId: String = "user_1",
        sid: String = "session_1",
        expiresAtMillis: Long,
        refreshToken: String = "refresh_1",
        teakUserId: String? = "teak_1",
    ) = AuthSession(
        clientId = clientId,
        accessToken = jwt(clientId, userId, sid, expiresAtMillis / 1000),
        refreshToken = refreshToken,
        expiresAtMillis = expiresAtMillis,
        sessionId = sid,
        user = SessionUser(userId, "ada@example.com", true, "Ada", teakUserId),
    )
}

class FakeOutbox : Outbox {
    override val items = MutableStateFlow<List<OutboxItem>>(emptyList())
    override val pendingEdits = MutableStateFlow<Map<String, List<CardFieldChange>>>(emptyMap())

    override suspend fun add(items: List<OutboxItem>) = set(this.items.value + items)

    override suspend fun next(): OutboxItem? = items.value.firstOrNull()

    override suspend fun remove(id: String) = set(items.value.filterNot { it.id == id })

    override suspend fun clear() = set(emptyList())

    private fun set(next: List<OutboxItem>) {
        items.value = next
        pendingEdits.value = next.filterIsInstance<OutboxItem.Edit>().groupBy({ it.cardId }, { it.change })
    }
}

class FakeOfflineCopies : OfflineCopies {
    val cards = mutableMapOf<String, Card>()
    override val kept = MutableStateFlow<Set<String>>(emptySet())
    override val changes = MutableStateFlow(0L)

    override suspend fun keep(card: Card) {
        cards[card.id] = card
        kept.value += card.id
    }

    override suspend fun remove(id: String) {
        cards -= id
        kept.value -= id
    }

    override suspend fun card(id: String): Card? = cards[id]

    override suspend fun update(card: Card) {
        if (card.id in cards) cards[card.id] = card
    }

    override suspend fun edit(id: String, change: (Card) -> Card) {
        cards[id]?.let { cards[id] = change(it) }
    }

    override fun file(id: String): File? = null

    override suspend fun clear() {
        cards.clear()
        kept.value = emptySet()
    }
}
