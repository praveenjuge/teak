package com.praveenjuge.teak.core.data.api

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
    private val now: () -> Long = System::currentTimeMillis,
) : TeakApi {
    private val root = baseUrl.trimEnd('/').toHttpUrl()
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

    fun refresh() = generation.update { it + 1 }

    override fun subscribe(request: V1Request): Flow<Result<JsonElement>> = flow {
        var shown: String? = null
        var working = false
        while (true) {
            var seen = generation.value
            val asAccount = signedIn()
            val outcome = read(request)
            val key = outcome.fold({ it.toString() }, { "!" + ((it as? TeakException)?.let { e -> e.code ?: e.message } ?: it) }) +
                "|" + asAccount
            if (key != shown) {
                emit(outcome)
                shown = key
            }
            val stillWorking = outcome.getOrNull()?.let(WorkInProgress::holds) ?: working
            if (working && !stillWorking) {
                refresh()
                seen = generation.value
            }
            working = stillWorking
            waitForRefresh(seen, nextReadAfter(outcome, working))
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
        const val POLL_INTERVAL_MS = 2_500L
        const val AFTER_WRITE_WINDOW_MS = 20_000L
        const val RETRY_MS = 10_000L
        private const val CALL_TIMEOUT_MS = 30_000L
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
