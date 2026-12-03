package com.praveenjuge.teak.core.data.convex

import com.praveenjuge.teak.core.data.DeviceState
import com.praveenjuge.teak.core.data.TeakConfig
import com.praveenjuge.teak.core.model.UiText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.produceIn
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Test
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppApiTest {
    private val server = MockWebServer().apply { start() }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val device = object : DeviceState {
        override val online = MutableStateFlow(true)
        override val foreground = MutableStateFlow(true)
    }
    private val refreshes = ConcurrentLinkedQueue<Boolean>()

    /** Answers each function by name; [answer] gets the function and the request. */
    private fun answering(answer: (String, RecordedRequest) -> MockResponse) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                answer(functionName(request.path!!), request)
        }
    }

    /** `/app/search/semanticActions/requestSemanticResults` → `search/semanticActions:requestSemanticResults` */
    private fun functionName(path: String) = path.removePrefix("/app/").let { it.substringBeforeLast('/') + ":" + it.substringAfterLast('/') }

    private fun api(token: String? = "token_1", pollIntervalMs: Long = 50, afterWriteWindowMs: Long = 0) = AppApi(
        baseUrl = server.url("/").toString(),
        httpClient = OkHttpClient(),
        device = device,
        token = { forceRefresh ->
            refreshes += forceRefresh
            if (forceRefresh) "token_2" else token
        },
        signedIn = { token != null },
        sessionChanges = emptyFlow(),
        scope = scope,
        pollIntervalMs = pollIntervalMs,
        afterWriteWindowMs = afterWriteWindowMs,
    )

    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setBody(body)

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    @Test
    fun `a call posts its arguments as JSON to the function's path, signed in`() = runBlocking {
        answering { _, _ -> json("\"card_1\"") }

        val id = api().mutation(
            "cards:createCard",
            mapOf("content" to "Hi", "size" to 5L, "ratio" to 1.5, "tags" to listOf("a"), "meta" to mapOf("x" to null), "done" to false),
        )

        assertEquals(JsonPrimitive("card_1"), id)
        val request = server.takeRequest()
        assertEquals("/app/cards/createCard", request.path)
        assertEquals("Bearer token_1", request.getHeader("Authorization"))
        assertEquals("""{"content":"Hi","size":5,"ratio":1.5,"tags":["a"],"meta":{"x":null},"done":false}""", request.body.readUtf8())
    }

    @Test
    fun `a nested module keeps its path`() {
        assertEquals("http://x/app/search/semanticActions/requestSemanticResults", apiAt("http://x").urlFor("search/semanticActions:requestSemanticResults"))
    }

    @Test
    fun `an expired token is refreshed once and the call sent again`() = runBlocking {
        val auth = ConcurrentLinkedQueue<String?>()
        answering { _, request ->
            auth += request.getHeader("Authorization")
            if (request.getHeader("Authorization") == "Bearer token_1") json("""{"code":"UNAUTHENTICATED","error":"Sign in"}""", 401) else json("null")
        }

        api().mutation("cards:emptyTrash")

        assertEquals(listOf("Bearer token_1", "Bearer token_2"), auth.toList())
        assertEquals(listOf(false, true), refreshes.toList())
    }

    @Test
    fun `signed out, a call goes without a token and fails as unauthenticated`() = runBlocking {
        answering { _, request ->
            assertEquals(null, request.getHeader("Authorization"))
            json("""{"code":"UNAUTHENTICATED","error":"Sign in"}""", 401)
        }

        val failure = assertFailsWith<TeakException> { api(token = null).mutation("cards:emptyTrash") }

        assertEquals(AppApi.UNAUTHENTICATED, failure.code)
        assertTrue(failure.isRetryable)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `refused answers become the app's errors`() {
        fun failure(status: Int, body: String) = AppApi.failure(status, body)

        // A function's own error keeps its code and words, and a known code shows the catalog's.
        val duplicate = failure(400, """{"code":"CONFLICT","error":"x","data":{"code":"DUPLICATE_NAME","message":"A folder has that name"}}""")
        assertEquals("DUPLICATE_NAME", duplicate.code)
        assertEquals(UiText.of("errors.folders.DUPLICATE_NAME"), duplicate.text)
        assertEquals("Tag not found", failure(404, """{"code":"NOT_FOUND","error":"x","data":{"code":"NOT_FOUND","message":"Tag not found"}}""").message)
        assertEquals("Plain words", failure(400, """{"code":"BAD_REQUEST","error":"x","data":"Plain words"}""").message)
        // A function the backend doesn't have answers 404 with nothing of its own.
        assertEquals(AppApi.MISSING_FUNCTION, failure(404, """{"code":"NOT_FOUND","error":"Not found"}""").code)
        assertEquals(AppApi.INVALID_CURSOR, failure(400, """{"code":"INVALID_CURSOR","error":"The pagination cursor is invalid"}""").code)
        assertEquals(UiText.verbatim("Slow down"), failure(429, """{"code":"RATE_LIMITED","error":"Slow down"}""").text)
        assertEquals(UiText.of("native.errors.generic"), failure(500, """{"code":"INTERNAL_ERROR","error":"Something went wrong"}""").text)
        assertEquals(UiText.of("native.errors.generic"), failure(502, "<html>Bad gateway</html>").text)
        assertFalse(failure(500, """{"code":"INTERNAL_ERROR"}""").isRetryable)
        // Two writes to the same rows at once: the server asks for the write again, so the outbox keeps it.
        assertTrue(failure(503, """{"code":"SERVICE_UNAVAILABLE","error":"The service is busy. Retry the request."}""").isRetryable)
    }

    @Test
    fun `offline, a call fails as offline`() = runBlocking {
        val api = api()
        server.shutdown()

        val failure = assertFailsWith<TeakException> { api.mutation("cards:emptyTrash") }

        assertEquals(TeakException.OFFLINE, failure.code)
    }

    @Test
    fun `a live view reads again when asked and passes on only changes`() = runBlocking {
        val reads = AtomicInteger()
        answering { _, _ -> json("""{"count":${listOf(1, 1, 2)[minOf(reads.getAndIncrement(), 2)]}}""") }
        val api = api()
        val view = api.subscribe("cards:trashCount").produceIn(scope)

        assertEquals("1", view.receive().getOrThrow().jsonObject["count"].toString())
        api.refresh()
        waitFor { reads.get() == 2 }
        api.refresh()

        // The second read answered the same, so the next value is the third's.
        assertEquals("2", view.receive().getOrThrow().jsonObject["count"].toString())
        view.cancel()
    }

    @Test
    fun `the same answer signed out and then signed in is passed on both times`() = runBlocking {
        answering { _, _ -> json("null") }
        var signedIn = false
        val api = AppApi(server.url("/").toString(), OkHttpClient(), device, { null }, { signedIn }, emptyFlow(), scope)
        val view = api.subscribe("cards:getCard").produceIn(scope)
        view.receive()

        // Signed out, no card is anyone's; signed in, null means this one is gone.
        signedIn = true
        api.refresh()

        assertEquals(kotlinx.serialization.json.JsonNull, withTimeout(5_000) { view.receive() }.getOrThrow())
        view.cancel()
    }

    @Test
    fun `a view showing work in progress reads on its own until it settles`() = runBlocking {
        val reads = AtomicInteger()
        answering { _, _ ->
            if (reads.getAndIncrement() == 0) json("""{"page":[{"_id":"card_1","isProcessing":true}]}""") else json("""{"page":[{"_id":"card_1"}]}""")
        }
        val view = api().subscribe("cards:searchMobileCardSummariesPaginated").produceIn(scope)

        view.receive()
        assertEquals("""{"page":[{"_id":"card_1"}]}""", view.receive().getOrThrow().toString())
        val settled = reads.get()
        delay(250)
        assertEquals(settled, reads.get(), "nothing left to watch, so it waits to be asked")
        view.cancel()
    }

    @Test
    fun `when the work a view watched settles, the other views read again`() = runBlocking {
        val cardReads = AtomicInteger()
        val linkReads = AtomicInteger()
        answering { name, _ ->
            when (name) {
                "cards:getCard" ->
                    if (cardReads.getAndIncrement() == 0) json("""{"processingStatus":{"metadata":{"status":"in_progress"}}}""")
                    else json("""{"processingStatus":{"metadata":{"status":"completed"}}}""")
                else -> json("""[{"id":"card_2","title":"Title ${linkReads.incrementAndGet()}"}]""")
            }
        }
        val api = api()
        val links = api.subscribe("cards:getCardLinkTargets").produceIn(scope)
        links.receive()
        val card = api.subscribe("cards:getCard").produceIn(scope)

        card.receive()
        card.receive()

        // The link targets carry no work of their own, yet read again once the card settled.
        assertTrue(links.receive().getOrThrow().toString().contains("Title 2"))
        delay(150)
        assertEquals(2, linkReads.get(), "and only once")
        links.cancel()
        card.cancel()
    }

    @Test
    fun `in the background a view doesn't read on its own`() = runBlocking {
        device.foreground.value = false
        val reads = AtomicInteger()
        answering { _, _ -> reads.incrementAndGet(); json("""{"job":{"status":"running"}}""") }
        val view = api().subscribe("cards:getExportJob").produceIn(scope)

        view.receive()
        delay(250)

        assertEquals(1, reads.get())
        view.cancel()
    }

    @Test
    fun `writes go out one at a time, in the order they were made`() = runBlocking {
        val order = ConcurrentLinkedQueue<String>()
        answering { _, request ->
            val name = request.body.readUtf8().let { teakJson.parseToJsonElement(it).jsonObject["name"].toString() }
            order += name
            json("null").apply { if (name == "\"first\"") setBodyDelay(300, java.util.concurrent.TimeUnit.MILLISECONDS) }
        }
        val api = api()

        val first = async(Dispatchers.Default) { api.mutation("folders:updateFolder", mapOf("name" to "first")) }
        waitFor { server.requestCount == 1 }
        val second = async(Dispatchers.Default) { api.mutation("folders:updateFolder", mapOf("name" to "second")) }
        delay(100)
        assertEquals(1, server.requestCount, "the second waits for the first's answer")

        first.await()
        second.await()
        assertEquals(listOf("\"first\"", "\"second\""), order.toList())
    }

    @Test
    fun `a write makes live views read again`() = runBlocking {
        val reads = AtomicInteger()
        answering { name, _ -> if (name == "cards:trashCount") json("""{"count":${reads.getAndIncrement()}}""") else json("null") }
        val api = api(pollIntervalMs = 60_000)
        val view = api.subscribe("cards:trashCount").produceIn(scope)

        assertEquals("0", view.receive().getOrThrow().jsonObject["count"].toString())
        api.mutation("cards:emptyTrash")

        assertEquals("1", view.receive().getOrThrow().jsonObject["count"].toString())
        view.cancel()
    }

    @Test
    fun `reads work in progress the way the web does`() {
        fun holds(json: String) = WorkInProgress.holds(teakJson.parseToJsonElement(json))
        assertTrue(holds("""{"processingStatus":{"ai":{"status":"pending"}}}"""))
        assertTrue(holds("""{"processingStatus":{"archive":{"status":"in_progress"}}}"""))
        assertFalse(holds("""{"processingStatus":{"ai":{"status":"completed"}}}"""))
        assertTrue(holds("""{"page":[{"_id":"a"},{"_id":"b","isProcessing":true}]}"""))
        assertTrue(holds("""{"job":{"status":"running"},"canStartNew":false}"""))
        assertTrue(holds("""{"items":[],"isRefreshing":true}"""))
        assertFalse(holds("""{"items":[],"isRefreshing":false}"""))
        assertFalse(holds("null"))
    }

    @Test
    fun `the app API answers beside the deployment`() {
        assertEquals("https://happy-otter-123.convex.site", TeakConfig.appApiOrigin("https://happy-otter-123.convex.cloud"))
        assertEquals("http://127.0.0.1:4411", TeakConfig.appApiOrigin("http://127.0.0.1:4410"))
        assertEquals("http://127.0.0.1:4411", TeakConfig.appApiOrigin("http://127.0.0.1:4410/"))
    }

    @Test
    fun `release builds call the app API through the edge proxy`() {
        val dev = TeakConfig("https://happy-otter-123.convex.cloud", "1.0.99", isDebug = true)
        assertEquals("https://happy-otter-123.convex.site", dev.appApiUrl)
        val release = dev.copy(isDebug = false, appApiBaseUrl = "https://teakvault.com/api/")
        assertEquals("https://teakvault.com/api", release.appApiUrl)
    }

    private suspend fun waitFor(condition: () -> Boolean) = withTimeout(5_000) {
        while (!condition()) delay(10)
    }

    private fun apiAt(base: String) = AppApi(base, OkHttpClient(), device, { null }, { false }, emptyFlow(), scope)
}
