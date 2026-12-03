package com.praveenjuge.teak.core.data.convex

import com.praveenjuge.teak.core.data.DeviceState
import com.praveenjuge.teak.core.data.auth.SignInException
import com.praveenjuge.teak.core.model.UiText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Teak's backend over the app API: `POST /app/<module>/<name>` runs one of the functions the apps call, with its
 * arguments as the JSON body, signed in with the session's access token. It answers with the function's own result,
 * and a failure as `{ code, error, data }`, where `data` is a function error's own fields.
 *
 * Nothing is pushed. A live view ([subscribe]) reads when it starts and again whenever Teak comes to the foreground,
 * the network comes back, someone signs in or out, or a call finishes. While Teak is on screen it also reads every
 * [pollIntervalMs] for [afterWriteWindowMs] after a write, and while what it shows is still being worked on (a card
 * being processed, a job running, a summary being rebuilt). Writes go out one at a time, in the order they were made.
 */
class AppApi(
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
    private val now: () -> Long = System::currentTimeMillis,
) : ConvexApi {
    private val root = baseUrl.trimEnd('/')
    private val http = httpClient.newBuilder().callTimeout(CALL_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS).build()
    private val generation = MutableStateFlow(0L)
    private val writes = Mutex()

    @Volatile private var lastWriteEndedAt = Long.MIN_VALUE / 2

    init {
        scope.launch { device.online.drop(1).filter { it }.collect { refresh() } }
        scope.launch { device.foreground.drop(1).filter { it }.collect { refresh() } }
        scope.launch { sessionChanges.distinctUntilChanged().drop(1).collect { refresh() } }
    }

    override val isConnected: Flow<Boolean> = device.online

    override val connectedNow: Boolean get() = device.online.value

    override val authenticatedNow: Boolean get() = signedIn()

    /** Makes every live view read again. */
    fun refresh() = generation.update { it + 1 }

    override fun subscribe(name: String, args: Map<String, Any?>): Flow<Result<JsonElement>> = flow {
        // What was shown last: the answer's JSON, or a failure's code, and whether it was read signed in, so an
        // unchanged answer isn't passed on again, but the same one signed in and out is (a card is null to no one).
        var shown: String? = null
        var working = false
        while (true) {
            var seen = generation.value
            val asAccount = signedIn()
            val outcome = read(name, args)
            val key = outcome.fold({ it.toString() }, { "!" + ((it as? TeakException)?.let { e -> e.code ?: e.message } ?: it) }) +
                "|" + asAccount
            if (key != shown) {
                emit(outcome)
                shown = key
            }
            val stillWorking = outcome.getOrNull()?.let(WorkInProgress::holds) ?: working
            // The work this view watched has settled, and what it changed can show in other views too (a linked
            // card's title), so they read again. This view has just read, so it doesn't count the refresh.
            if (working && !stillWorking) {
                refresh()
                seen = generation.value
            }
            working = stillWorking
            waitForRefresh(seen, nextReadAfter(outcome, working))
        }
    }

    private suspend fun read(name: String, args: Map<String, Any?>): Result<JsonElement> =
        try {
            Result.success(raw(name, args))
        } catch (e: IOException) {
            Result.failure(offlineException(e))
        } catch (e: TeakException) {
            Result.failure(e)
        } catch (e: SignInException) {
            Result.failure(e)
        } catch (e: IllegalArgumentException) {
            // An answer that isn't JSON, or arguments that can't be sent.
            Result.failure(e)
        }

    /** How long a view waits before reading on its own; null waits until something asks it to. */
    private fun nextReadAfter(outcome: Result<JsonElement>, working: Boolean): Long? {
        if (!device.foreground.value || !device.online.value) return null
        if (outcome.isFailure) {
            // Signed out, a view waits for the next sign-in; any other failure is tried again after a while.
            return if ((outcome.exceptionOrNull() as? TeakException)?.code == UNAUTHENTICATED) null else retryMs
        }
        val recentWrite = now() - lastWriteEndedAt < afterWriteWindowMs
        return if (recentWrite || working) pollIntervalMs else null
    }

    private suspend fun waitForRefresh(seen: Long, atMostMs: Long?) {
        if (atMostMs == null) {
            generation.first { it != seen }
        } else {
            withTimeoutOrNull(atMostMs) { generation.first { it != seen } }
        }
    }

    override suspend fun mutation(name: String, args: Map<String, Any?>): JsonElement = write(name, args)

    override suspend fun action(name: String, args: Map<String, Any?>): JsonElement {
        if (name !in READ_ONLY_ACTIONS) return write(name, args)
        // A search ranking it stored: views read once more, but no window of reading starts.
        try {
            return call(name, args)
        } finally {
            refresh()
        }
    }

    /** A write: after the ones before it, then every live view reads again. */
    private suspend fun write(name: String, args: Map<String, Any?>): JsonElement =
        writes.withLock {
            try {
                call(name, args)
            } finally {
                lastWriteEndedAt = now()
                refresh()
            }
        }

    private suspend fun call(name: String, args: Map<String, Any?>): JsonElement =
        try {
            raw(name, args)
        } catch (e: IOException) {
            throw offlineException(e)
        }

    /** The function's result; throws [TeakException] for an answer the app API refused and [IOException] offline. */
    internal suspend fun raw(name: String, args: Map<String, Any?>): JsonElement {
        val body = args.toJson().toString()
        val sent = token(false)
        var (status, text) = send(name, body, sent)
        // An access token can expire between asking for it and using it.
        if (status == 401 && sent != null) {
            val fresh = token(true)
            if (fresh != null) {
                val retried = send(name, body, fresh)
                status = retried.first
                text = retried.second
            }
        }
        if (status !in 200..299) throw failure(status, text)
        return if (text.isBlank()) JsonNull else teakJson.parseToJsonElement(text)
    }

    /** `cards:getCard` → `/app/cards/getCard`. */
    internal fun urlFor(name: String): String = "$root/app/" + name.replace(':', '/')

    private suspend fun send(name: String, body: String, token: String?): Pair<Int, String> {
        val request = Request.Builder()
            .url(urlFor(name))
            .post(body.toRequestBody(JSON))
            .apply { token?.let { header("Authorization", "Bearer $it") } }
            .build()
        // Reading the body blocks, and a screen's reads resume on the main thread, where Android refuses network.
        return withContext(Dispatchers.IO) {
            http.newCall(request).await().use { response ->
                val bytes = response.body?.bytes() ?: ByteArray(0)
                if (bytes.size > MAX_ANSWER_BYTES) throw TeakException(null, GENERIC_FAILURE, text = UiText.of("native.errors.generic"))
                response.code to bytes.decodeToString()
            }
        }
    }

    companion object {
        const val POLL_INTERVAL_MS = 2_500L
        const val AFTER_WRITE_WINDOW_MS = 20_000L
        const val RETRY_MS = 10_000L
        private const val CALL_TIMEOUT_MS = 30_000L
        private const val MAX_ANSWER_BYTES = 8 * 1024 * 1024
        private val JSON = "application/json".toMediaType()

        /** Calls that only read: they make live views read once more, but start no window of reading after them. */
        val READ_ONLY_ACTIONS = setOf("search/semanticActions:requestSemanticResults")

        /** The app's error for an answer the app API refused. */
        fun failure(status: Int, text: String): TeakException {
            val body = runCatching { teakJson.parseToJsonElement(text) }.getOrNull() as? JsonObject
            val code = body?.string("code")
            val error = body?.string("error")
            val data = body?.get("data")
            // A function's own error: its code and words, as the function threw them.
            if (data is JsonObject) {
                val dataCode = data.string("code")
                val message = data.string("message")
                if (dataCode != null || message != null) {
                    return message?.let { TeakException(dataCode, it) }
                        ?: TeakException(dataCode, GENERIC_FAILURE, text = dataCode?.let(TeakException::textFor) ?: UiText.of("native.errors.generic"))
                }
            }
            if (data is JsonPrimitive && data.isString) return TeakException(code, data.content)
            return when {
                status == 401 -> TeakException(UNAUTHENTICATED, error ?: "User must be authenticated")
                // A function this backend doesn't have yet, so a caller can fall back to an older one.
                status == 404 && code == "NOT_FOUND" -> TeakException(MISSING_FUNCTION, GENERIC_FAILURE, text = UiText.of("native.errors.generic"))
                code == TeakException.RATE_LIMITED -> TeakException(code, error ?: GENERIC_FAILURE)
                // The server's own words for a request it refused (a bad cursor, invalid arguments) aren't for people.
                else -> TeakException(code, GENERIC_FAILURE, text = UiText.of("native.errors.generic"))
            }
        }

        const val UNAUTHENTICATED = "UNAUTHENTICATED"
        const val MISSING_FUNCTION = "MISSING_FUNCTION"
        const val INVALID_CURSOR = "INVALID_CURSOR"
    }
}

/** The arguments as the JSON body the app API takes. */
internal fun Map<String, Any?>.toJson(): JsonObject = JsonObject(mapValues { (_, value) -> value.toJson() })

private fun Any?.toJson(): JsonElement = when (this) {
    null -> JsonNull
    is JsonElement -> this
    is String -> JsonPrimitive(this)
    is Boolean -> JsonPrimitive(this)
    is Number -> JsonPrimitive(this)
    is Map<*, *> -> JsonObject(entries.associate { (key, value) -> key.toString() to value.toJson() })
    is Iterable<*> -> JsonArray(map { it.toJson() })
    is Array<*> -> JsonArray(map { it.toJson() })
    else -> throw IllegalArgumentException("Can't send ${this::class.simpleName} to the app API")
}

/** Runs the call on OkHttp's threads; cancelling the coroutine cancels the request. */
private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    enqueue(
        object : Callback {
            override fun onResponse(call: Call, response: Response) = continuation.resume(response) { _, _, _ -> response.close() }

            override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)
        },
    )
    continuation.invokeOnCancellation { cancel() }
}
