package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.data.DeviceState
import com.praveenjuge.teak.core.data.auth.SignInException
import com.praveenjuge.teak.core.model.UiText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class HttpTeakApi(
    baseUrl: String,
    httpClient: OkHttpClient,
    private val device: DeviceState,
    private val token: suspend (forceRefresh: Boolean) -> String?,
    private val signedIn: () -> Boolean,
    sessionChanges: Flow<Any?>,
    scope: CoroutineScope,
    private val pollIntervalMs: Long = POLL_INTERVAL_MS,
    private val afterWriteWindowMs: Long = AFTER_WRITE_WINDOW_MS,
    private val retryMs: Long = RETRY_MS,
    livePingMs: Long = LiveLibrary.PING_MS,
    private val now: () -> Long = System::currentTimeMillis,
) : TeakApi {
    private val root = baseUrl.trimEnd('/').toHttpUrl()
    private val http = httpClient.newBuilder().callTimeout(CALL_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS).build()
    private val generation = MutableStateFlow(0L)
    private val writes = Mutex()
    private val live = LiveLibrary(root, httpClient, livePingMs)
    private val views: MutableSet<LiveView> = ConcurrentHashMap.newKeySet()
    private val known = KnownAnswers()

    /** Whether the vault is telling the app of its changes. */
    @Volatile private var isLive = false

    @Volatile private var lastWriteEndedAt = Long.MIN_VALUE / 2

    init {
        scope.launch { device.online.drop(1).filter { it }.collect { refresh() } }
        scope.launch { device.foreground.drop(1).filter { it }.collect { refresh() } }
        scope.launch {
            sessionChanges.distinctUntilChanged().drop(1).collect {
                known.clear()
                refresh()
            }
        }
        scope.launch {
            combine(sessionChanges, device.online, device.foreground) { account, online, foreground ->
                account.takeIf { online && foreground }
            }.distinctUntilChanged().collectLatest { account -> if (account != null) followLibrary() }
        }
    }

    override val isConnected: Flow<Boolean> = device.online

    override val connectedNow: Boolean get() = device.online.value

    override val authenticatedNow: Boolean get() = signedIn()

    fun refresh() = generation.update { it + 1 }

    override fun known(request: V1Request): JsonElement? = known.at(generation.value, request)

    /** The first pages of the lists read last, and the generation each was read in. */
    private class KnownAnswers {
        private val answers = object : LinkedHashMap<V1Request, Pair<Long, JsonElement>>(16, 0.75f, true) {
            override fun removeEldestEntry(eldest: Map.Entry<V1Request, Pair<Long, JsonElement>>) = size > KNOWN_ANSWERS
        }

        @Synchronized fun at(generation: Long, request: V1Request): JsonElement? =
            answers[request]?.takeIf { it.first == generation }?.second

        @Synchronized fun keep(generation: Long, request: V1Request, answer: JsonElement) {
            if (request.operation != "listCards" || request.query.any { it.first == "cursor" }) return
            answers[request] = generation to answer
        }

        @Synchronized fun clear() = answers.clear()
    }

    /** How many of the vault's changes a view shows, and the answer the latest brought along, if any. */
    private class Told(val changes: Long, val answer: JsonObject? = null)

    /** A view on screen, and what the vault told it. */
    private class LiveView(request: V1Request) {
        val scope = LiveScope(request.path, request.query)
        val told = MutableStateFlow(Told(0))
    }

    /** Holds the live socket until cancelled, connecting again with a fresh token whenever it drops. */
    private suspend fun followLibrary() {
        var backoffMs = FIRST_RECONNECT_MS
        while (true) {
            val opened = now()
            try {
                token(false)?.let { live.follow(it, ::changed) }
            } catch (_: IOException) {
            } catch (_: TeakException) {
            } catch (_: SignInException) {
            } catch (_: IllegalArgumentException) {
            } finally {
                isLive = false
            }
            if (now() - opened > STEADY_MS) backoffMs = FIRST_RECONNECT_MS
            delay(backoffMs)
            backoffMs = minOf(backoffMs * 2, LAST_RECONNECT_MS)
        }
    }

    private fun changed(change: LibraryChange) {
        isLive = true
        views.forEach { view -> 
            if (view.scope.shows(change)) view.told.update { Told(it.changes + 1, view.scope.answerIn(change)) }
        }
    }

    override fun subscribe(request: V1Request): Flow<Result<JsonElement>> = flow {
        val view = LiveView(request)
        views += view
        try {
            readWhileShown(request, view)
        } finally {
            views -= view
        }
    }

    private suspend fun FlowCollector<Result<JsonElement>>.readWhileShown(request: V1Request, view: LiveView) {
        var shown: String? = null
        var working = false
        var seen = Long.MIN_VALUE
        var told = view.told.value
        var updatedAt = Double.NEGATIVE_INFINITY
        /** The vault's own answer, when its latest change is all that's new. */
        fun brought(asked: Long, latest: Told): JsonObject? =
            latest.answer.takeIf { latest !== told && asked == seen }?.takeIf { it.updatedAt() >= updatedAt }
        while (true) {
            val asked = generation.value
            val latest = view.told.value
            val brought = brought(asked, latest)
            seen = asked
            told = latest
            val started = now()
            val asAccount = signedIn()
            val outcome = if (brought != null) Result.success(brought) else read(request)
            outcome.onSuccess { known.keep(asked, request, it) }
            updatedAt = (outcome.getOrNull() as? JsonObject)?.updatedAt() ?: Double.NEGATIVE_INFINITY
            val key = outcome.fold({ it.toString() }, { "!" + ((it as? TeakException)?.let { e -> e.code ?: e.message } ?: it) }) +
                "|" + asAccount
            if (key != shown) {
                emit(outcome)
                shown = key
            }
            val stillWorking = outcome.getOrNull()?.let(WorkInProgress::holds) ?: working
            if (working && !stillWorking && !isLive) {
                refresh()
                seen = generation.value
            }
            working = stillWorking
            waitForRefresh(nextReadAfter(outcome, working), generation to seen, view.told to told)
            if (isLive && brought(generation.value, view.told.value) == null) {
                val early = view.scope.paceMs - (now() - started)
                if (early > 0) waitForRefresh(early, generation to seen)
                // A write's answer and the vault's word of it then cause one read.
                delay(SETTLE_MS)
            }
        }
    }

    private suspend fun read(request: V1Request): Result<JsonElement> =
        try {
            Result.success(raw(request))
        } catch (e: IOException) {
            Result.failure(offlineException(e))
        } catch (e: TeakException) {
            Result.failure(e)
        } catch (e: SignInException) {
            Result.failure(e)
        } catch (e: IllegalArgumentException) {
            Result.failure(e)
        }

    private fun nextReadAfter(outcome: Result<JsonElement>, working: Boolean): Long? {
        if (!device.foreground.value || !device.online.value) return null
        if (outcome.isFailure) {
            val failure = outcome.exceptionOrNull() as? TeakException
            if (failure?.code == UNAUTHENTICATED || failure?.isNotFound == true) return null
            return retryMs
        }
        if (isLive) return if (working) LIVE_POLL_INTERVAL_MS else null
        val recentWrite = now() - lastWriteEndedAt < afterWriteWindowMs
        return if (recentWrite || working) pollIntervalMs else null
    }

    private fun JsonObject.updatedAt(): Double = string("updatedAt")?.toDoubleOrNull() ?: Double.NEGATIVE_INFINITY

    /** Waits until one of [flows] is past what was seen of it, or for [atMostMs]. */
    private suspend fun waitForRefresh(atMostMs: Long?, vararg flows: Pair<StateFlow<Any>, Any>) {
        val told = flows.map { (flow, seen) -> flow.filter { it != seen } }.merge()
        if (atMostMs == null) told.first() else withTimeoutOrNull(atMostMs) { told.first() }
    }

    override suspend fun write(request: V1Request): JsonElement =
        writes.withLock {
            try {
                raw(request)
            } catch (e: IOException) {
                throw offlineException(e)
            } finally {
                if (request.refreshesViews) {
                    lastWriteEndedAt = now()
                    refresh()
                }
            }
        }

    internal suspend fun raw(request: V1Request): JsonElement {
        var (status, text) = signedSend(request)
        if (status == 403 && request.operation != BOOTSTRAP_OPERATION && needsBootstrap(text) && bootstrap()) {
            val retried = signedSend(request)
            status = retried.first
            text = retried.second
        }
        if (status !in 200..299) throw failure(status, text)
        return if (text.isBlank()) JsonNull else teakJson.parseToJsonElement(text)
    }

    private suspend fun signedSend(request: V1Request): Pair<Int, String> {
        val sent = token(false)
        val first = send(request, sent)
        if (first.first == 401 && sent != null) {
            val fresh = token(true)
            if (fresh != null) return send(request, fresh)
        }
        return first
    }

    private suspend fun bootstrap(): Boolean {
        val (status, text) = signedSend(bootstrapRequest())
        if (status !in 200..299) return false
        val answer = runCatching { teakJson.parseToJsonElement(text) }.getOrNull() as? JsonObject
        return answer?.string("status") == "ok"
    }

    internal fun urlFor(request: V1Request): HttpUrl = urlFor(root, request)

    private suspend fun send(request: V1Request, token: String?): Pair<Int, String> {
        val call = Request.Builder()
            .url(urlFor(request))
            .method(request.method, requestBody(request))
            .header(TEAK_CLIENT_HEADER, request.client)
            .apply { token?.let { header("Authorization", "Bearer $it") } }
            .build()
        // Reading the body blocks, and a screen's reads resume on the main thread, where Android refuses network.
        return withContext(Dispatchers.IO) {
            http.newCall(call).await().use { response ->
                val bytes = response.body?.bytes() ?: ByteArray(0)
                if (bytes.size > MAX_ANSWER_BYTES) throw TeakException(null, GENERIC_FAILURE, text = UiText.of("native.errors.generic"))
                response.code to bytes.decodeToString()
            }
        }
    }

    companion object {
        /** How often a view reads while there's work to watch and the live socket is down. */
        const val POLL_INTERVAL_MS = 2_500L

        /** How often it does with the socket up, in case a change was missed. */
        private const val LIVE_POLL_INTERVAL_MS = 15_000L
        private const val SETTLE_MS = 100L
        private const val FIRST_RECONNECT_MS = 1_000L
        private const val LAST_RECONNECT_MS = 30_000L
        private const val STEADY_MS = 60_000L
        const val AFTER_WRITE_WINDOW_MS = 20_000L
        const val RETRY_MS = 10_000L
        private const val CALL_TIMEOUT_MS = 30_000L

        /** Enough for Home, its pinned cards, the folders read ahead and a few views opened since. */
        private const val KNOWN_ANSWERS = 12

        private const val MAX_ANSWER_BYTES = 8 * 1024 * 1024
        private val JSON = "application/json".toMediaType()
        const val TEAK_CLIENT_HEADER = "Teak-Client"
        private const val BOOTSTRAP_OPERATION = "bootstrapAccount"
        const val UNAUTHENTICATED = "UNAUTHENTICATED"

        fun bootstrapRequest(authMethod: String? = null) = V1Request(
            BOOTSTRAP_OPERATION,
            "POST",
            "/v1/me/bootstrap",
            body = buildJsonObject {
                put("platform", ANDROID_CLIENT)
                authMethod?.let { put("authMethod", it) }
            },
        )

        fun urlFor(root: HttpUrl, request: V1Request): HttpUrl {
            val builder = root.newBuilder()
            request.path.trim('/').split('/').forEach { builder.addPathSegment(it) }
            request.query.forEach { (name, value) -> builder.addQueryParameter(name, value) }
            return builder.build()
        }

        /** The JSON body; a POST, PUT or PATCH without one still sends an empty body, as OkHttp requires. */
        fun requestBody(request: V1Request) = request.body?.toString()?.toRequestBody(JSON)
            ?: if (request.method == "GET" || request.method == "DELETE") null else ByteArray(0).toRequestBody(JSON)

        private fun needsBootstrap(text: String): Boolean {
            val body = runCatching { teakJson.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return false
            return body.string("code") == "ACCOUNT_UNAVAILABLE" && body.string("reason") == "missing_mapping"
        }

        fun failure(status: Int, text: String): TeakException {
            val body = runCatching { teakJson.parseToJsonElement(text) }.getOrNull() as? JsonObject
            val code = body?.string("code")
            val error = body?.string("error")
            return when {
                status == 401 -> TeakException(UNAUTHENTICATED, error ?: "User must be authenticated", status = status)
                code == TeakException.RATE_LIMITED -> TeakException(code, error ?: GENERIC_FAILURE, status = status)
                code != null && (TeakException.textFor(code) != null || error?.let(TeakException::textForFolderMessage) != null) ->
                    TeakException(code, error ?: GENERIC_FAILURE, status = status)
                else -> TeakException(code, error ?: GENERIC_FAILURE, text = UiText.of("native.errors.generic"), status = status)
            }
        }
    }
}

private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    enqueue(
        object : Callback {
            override fun onResponse(call: Call, response: Response) = continuation.resume(response) { _, _, _ -> response.close() }

            override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)
        },
    )
    continuation.invokeOnCancellation { cancel() }
}
