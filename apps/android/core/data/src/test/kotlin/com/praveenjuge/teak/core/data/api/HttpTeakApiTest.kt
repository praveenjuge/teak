package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.data.DeviceState
import com.praveenjuge.teak.core.data.TeakConfig
import com.praveenjuge.teak.core.model.CardFieldChange
import com.praveenjuge.teak.core.model.UiText
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.produceIn
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.flowOf
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.File
import org.junit.After
import org.junit.Test
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HttpTeakApiTest {
    private val server = MockWebServer().apply { start() }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val device = object : DeviceState {
        override val online = MutableStateFlow(true)
        override val foreground = MutableStateFlow(true)
    }
    private val refreshes = ConcurrentLinkedQueue<Boolean>()

    private fun answering(answer: (String, RecordedRequest) -> MockResponse) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) =
                answer("${request.method} ${request.requestUrl!!.encodedPath.removePrefix("/api")}", request)
        }
    }

    private fun api(token: String? = "token_1", pollIntervalMs: Long = 50, afterWriteWindowMs: Long = 0) = HttpTeakApi(
        baseUrl = server.url("/api/").toString(),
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
    fun `a write sends its JSON to its v1 path, signed in and naming the app`() = runBlocking {
        answering { _, _ -> json(CREATED) }

        val id = api().send(V1.createCard(V1Wire.CreateCardRequest(content = "Hi", source = "android")))

        assertEquals("card_1", id)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/v1/cards", request.path)
        assertEquals("Bearer token_1", request.getHeader("Authorization"))
        assertEquals("android", request.getHeader("Teak-Client"))
        assertEquals("""{"content":"Hi","source":"android"}""", request.body.readUtf8())
    }

    @Test
    fun `the share target names itself`() = runBlocking {
        answering { _, _ -> json(CREATED) }

        api().send(V1.createCard(V1Wire.CreateCardRequest(content = "Hi"), SHARE_INTENT_CLIENT))

        assertEquals("share_intent", server.takeRequest().getHeader("Teak-Client"))
    }

    @Test
    fun `a request's query repeats a name for each value and escapes it`() {
        val url = HttpTeakApi.urlFor(
            "https://teakvault.com/api".toHttpUrl(),
            V1.listCards(listOf("q" to "a&b c", "type" to "image", "type" to "link")).request,
        )
        assertEquals("https://teakvault.com/api/v1/cards?include=metadata%2Cprocessing&q=a%26b%20c&type=image&type=link", url.toString())
    }

    @Test
    fun `a write without a body still sends an empty one`() = runBlocking {
        answering { _, _ -> json("""{"cardId":"c1","isDeleted":false}""") }

        api().send(V1.restoreCard("c1"))

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/v1/cards/c1/restore", request.path)
        assertEquals(0L, request.bodySize)
    }

    @Test
    fun `each card edit goes to its own v1 request`() {
        fun sent(change: CardFieldChange) = V1.editCard("c1", change).request.let { "${it.method} ${it.path} ${it.query} ${it.body}" }

        assertEquals("""PATCH /v1/cards/c1 [] {"tags":["a"]}""", sent(CardFieldChange.Tags(listOf("a"))))
        assertEquals("""PATCH /v1/cards/c1 [] {"removeAiTags":["Color"]}""", sent(CardFieldChange.RemoveAiTag("Color")))
        assertEquals("""PATCH /v1/cards/c1 [] {"metadataTitle":"Field notes"}""", sent(CardFieldChange.MetadataTitle("Field notes")))
        assertEquals("""PATCH /v1/cards/c1 [] {"url":"https://example.org"}""", sent(CardFieldChange.Url("https://example.org")))
        assertEquals("""PATCH /v1/cards/c1 [] {"addColors":["#FF5500"]}""", sent(CardFieldChange.AddColor("#FF5500")))
        assertEquals("""PATCH /v1/cards/c1 [] {"isArchived":false}""", sent(CardFieldChange.Archive(false)))
        assertEquals("""PATCH /v1/cards/c1/favorite [] {"isFavorited":true}""", sent(CardFieldChange.Favorite(true)))
        assertEquals("POST /v1/cards/c1/done [] null", sent(CardFieldChange.Done(true)))
        assertEquals("DELETE /v1/cards/c1/done [] null", sent(CardFieldChange.Done(false)))
        assertEquals("DELETE /v1/cards/c1 [] null", sent(CardFieldChange.MoveToTrash))
        assertEquals("POST /v1/cards/c1/restore [] null", sent(CardFieldChange.Restore))
    }

    @Test
    fun `a list's first page stays known until a write, and only then`() = runBlocking {
        answering { _, _ -> json("""{"items":[],"pageInfo":{"hasMore":false,"nextCursor":null}}""") }
        val api = api()
        val folder = V1.listCards(listOf("folder" to "f1"))
        assertNull(api.known(folder.request))

        api.subscribe(folder).first().getOrThrow()
        api.send(V1.recordCardOpened("c1"))
        assertTrue(api.known(folder.request) != null)
        assertNull(api.known(V1.listCards(listOf("folder" to "f2")).request))

        api.send(V1.deleteCard("c1"))
        assertNull(api.known(folder.request))
    }

    @Test
    fun `an expired token is refreshed once and the call sent again`() = runBlocking {
        val auth = ConcurrentLinkedQueue<String?>()
        answering { _, request ->
            auth += request.getHeader("Authorization")
            if (request.getHeader("Authorization") == "Bearer token_1") {
                json("""{"code":"UNAUTHORIZED","error":"Invalid or expired access token"}""", 401)
            } else {
                json("""{"count":0,"more":false}""")
            }
        }

        api().send(V1.emptyTrash())

        assertEquals(listOf("Bearer token_1", "Bearer token_2"), auth.toList())
        assertEquals(listOf(false, true), refreshes.toList())
    }

    @Test
    fun `signed out, a call goes without a token and fails as unauthenticated`() = runBlocking {
        answering { _, request ->
            assertEquals(null, request.getHeader("Authorization"))
            json("""{"code":"UNAUTHORIZED","error":"Missing bearer token"}""", 401)
        }

        val failure = assertFailsWith<TeakException> { api(token = null).send(V1.emptyTrash()) }

        assertEquals(HttpTeakApi.UNAUTHENTICATED, failure.code)
        assertTrue(failure.isRetryable)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `a new account is made on its first refused call, then the call is sent again`() = runBlocking {
        val calls = ConcurrentLinkedQueue<String>()
        var bootstrapped = false
        answering { route, request ->
            calls += route
            when {
                route == "POST /v1/me/bootstrap" -> {
                    assertEquals("""{"platform":"android"}""", request.body.readUtf8())
                    bootstrapped = true
                    json("""{"status":"ok"}""")
                }
                !bootstrapped -> json("""{"code":"ACCOUNT_UNAVAILABLE","error":"Account unavailable","reason":"missing_mapping"}""", 403)
                else -> json("""{"data":{"id":"u1","email":"a@b.c","locale":"en"}}""")
            }
        }

        val me = api().send(V1.getMe())

        assertEquals("en", me.locale)
        assertEquals(listOf("GET /v1/me", "POST /v1/me/bootstrap", "GET /v1/me"), calls.toList())
    }

    @Test
    fun `something not found reads as null and doesn't read again on its own`() = runBlocking {
        val reads = AtomicInteger()
        answering { _, _ -> reads.incrementAndGet(); json("""{"code":"NOT_FOUND","error":"Card not found"}""", 404) }
        val api = HttpTeakApi(server.url("/api").toString(), OkHttpClient(), device, { "t" }, { true }, emptyFlow(), scope, retryMs = 50)

        assertNull(api.subscribe(V1.getCard("gone")).notFoundAsNull().first().getOrThrow())
        delay(200)
        assertEquals(1, reads.get())
        assertEquals("/api/v1/cards/gone?includeTrashed=true", server.takeRequest().path)
    }

    @Test
    fun `recording that a card was opened leaves live views as they are`() = runBlocking {
        val reads = AtomicInteger()
        val opened = AtomicInteger()
        answering { route, _ ->
            when (route) {
                "GET /v1/trash/count" -> json("""{"count":${reads.getAndIncrement()},"more":false}""")
                "POST /v1/cards/c1/opened" -> MockResponse().setResponseCode(204).also { opened.incrementAndGet() }
                else -> json("""{"count":0,"more":false}""")
            }
        }
        val api = api(pollIntervalMs = 60_000)
        val view = api.subscribe(V1.getTrashCount().request).produceIn(scope)

        assertEquals("0", view.receive().getOrThrow().jsonObject["count"].toString())
        api.send(V1.recordCardOpened("c1"))

        assertNull(withTimeoutOrNull(500) { view.receive() })
        assertEquals(1, opened.get())
        assertEquals(1, reads.get())
        view.cancel()
    }

    @Test
    fun `refused answers become the app's errors`() {
        fun failure(status: Int, body: String) = HttpTeakApi.failure(status, body)

        val duplicate = failure(409, """{"code":"CONFLICT","error":"A folder with this name already exists"}""")
        assertEquals(UiText.of("errors.folders.DUPLICATE_NAME"), duplicate.text)
        assertEquals(409, duplicate.status)
        assertEquals(UiText.of("errors.cards.CARD_LIMIT_REACHED"), failure(403, """{"code":"CARD_LIMIT_REACHED","error":"x"}""").text)
        assertEquals(
            UiText.of("native.actions.pinLimit", count = 12),
            failure(400, """{"code":"PIN_LIMIT_REACHED","error":"You can pin up to 12 cards. Unpin one first."}""").text,
        )
        assertTrue(failure(404, """{"code":"NOT_FOUND","error":"Card not found"}""").isNotFound)
        val badCursor = failure(400, """{"code":"INVALID_INPUT","error":"Invalid cursor"}""")
        assertEquals("INVALID_INPUT", badCursor.code)
        assertEquals(UiText.of("native.errors.generic"), badCursor.text)
        assertEquals(UiText.verbatim("Slow down"), failure(429, """{"code":"RATE_LIMITED","error":"Slow down"}""").text)
        assertEquals(UiText.of("native.errors.generic"), failure(500, """{"code":"INTERNAL_ERROR","error":"Something went wrong"}""").text)
        assertEquals(UiText.of("native.errors.generic"), failure(502, "<html>Bad gateway</html>").text)
        assertFalse(failure(500, """{"code":"INTERNAL_ERROR"}""").isRetryable)
        assertTrue(failure(503, """{"code":"SERVICE_UNAVAILABLE","error":"The service is busy. Retry the request."}""").isRetryable)
    }

    @Test
    fun `offline, a call fails as offline`() = runBlocking {
        val api = api()
        server.shutdown()

        val failure = assertFailsWith<TeakException> { api.send(V1.emptyTrash()) }

        assertEquals(TeakException.OFFLINE, failure.code)
    }

    @Test
    fun `a live view reads again when asked and passes on only changes`() = runBlocking {
        val reads = AtomicInteger()
        answering { _, _ -> json("""{"count":${listOf(1, 1, 2)[minOf(reads.getAndIncrement(), 2)]},"more":false}""") }
        val api = api()
        val view = api.subscribe(V1.getTrashCount().request).produceIn(scope)

        assertEquals("1", view.receive().getOrThrow().jsonObject["count"].toString())
        api.refresh()
        waitFor { reads.get() == 2 }
        api.refresh()

        assertEquals("2", view.receive().getOrThrow().jsonObject["count"].toString())
        view.cancel()
    }

    @Test
    fun `the same answer signed out and then signed in is passed on both times`() = runBlocking {
        answering { _, _ -> json("""{"count":0,"more":false}""") }
        var signedIn = false
        val api = HttpTeakApi(server.url("/api").toString(), OkHttpClient(), device, { null }, { signedIn }, emptyFlow(), scope)
        val view = api.subscribe(V1.getTrashCount().request).produceIn(scope)
        view.receive()

        signedIn = true
        api.refresh()

        assertEquals("""{"count":0,"more":false}""", withTimeout(5_000) { view.receive() }.getOrThrow().toString())
        view.cancel()
    }

    @Test
    fun `a view showing work in progress reads on its own until it settles`() = runBlocking {
        val reads = AtomicInteger()
        answering { _, _ ->
            if (reads.getAndIncrement() == 0) json("""{"items":[{"id":"card_1","isProcessing":true}]}""") else json("""{"items":[{"id":"card_1"}]}""")
        }
        val view = api().subscribe(V1.listCards(emptyList()).request).produceIn(scope)

        view.receive()
        assertEquals("""{"items":[{"id":"card_1"}]}""", view.receive().getOrThrow().toString())
        val settled = reads.get()
        delay(250)
        assertEquals(settled, reads.get(), "nothing left to watch, so it waits to be asked")
        view.cancel()
    }

    @Test
    fun `when the work a view watched settles, the other views read again`() = runBlocking {
        val cardReads = AtomicInteger()
        val linkReads = AtomicInteger()
        answering { route, _ ->
            when (route) {
                "GET /v1/cards/c1" ->
                    if (cardReads.getAndIncrement() == 0) json("""{"id":"c1","isProcessing":true}""")
                    else json("""{"id":"c1","isProcessing":false}""")
                else -> json("""{"items":[{"id":"card_2","title":"Title ${linkReads.incrementAndGet()}"}]}""")
            }
        }
        val api = api()
        val links = api.subscribe(V1.listCardLinkTargets(listOf("card_2")).request).produceIn(scope)
        links.receive()
        val card = api.subscribe(V1.getCard("c1").request).produceIn(scope)

        card.receive()
        card.receive()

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
        answering { _, _ -> reads.incrementAndGet(); json("""{"job":{"status":"running","isProcessing":true}}""") }
        val view = api().subscribe(V1.getTagOperation("op").request).produceIn(scope)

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
            json("""{"id":"f1","name":$name,"kind":"manual","createdAt":1,"updatedAt":1}""").apply {
                if (name == "\"first\"") setBodyDelay(300, java.util.concurrent.TimeUnit.MILLISECONDS)
            }
        }
        val api = api()

        val first = async(Dispatchers.Default) { api.send(V1.updateFolder("f1", V1Wire.FolderUpdateRequest(name = "first"))) }
        waitFor { server.requestCount == 1 }
        val second = async(Dispatchers.Default) { api.send(V1.updateFolder("f1", V1Wire.FolderUpdateRequest(name = "second"))) }
        delay(100)
        assertEquals(1, server.requestCount, "the second waits for the first's answer")

        first.await()
        second.await()
        assertEquals(listOf("\"first\"", "\"second\""), order.toList())
    }

    @Test
    fun `a write makes live views read again`() = runBlocking {
        val reads = AtomicInteger()
        answering { route, _ -> if (route == "GET /v1/trash/count") json("""{"count":${reads.getAndIncrement()},"more":false}""") else json("""{"count":0,"more":false}""") }
        val api = api(pollIntervalMs = 60_000)
        val view = api.subscribe(V1.getTrashCount().request).produceIn(scope)

        assertEquals("0", view.receive().getOrThrow().jsonObject["count"].toString())
        api.send(V1.emptyTrash())

        assertEquals("1", view.receive().getOrThrow().jsonObject["count"].toString())
        view.cancel()
    }

    @Test
    fun `reads work in progress the way the web does`() {
        fun holds(json: String) = WorkInProgress.holds(teakJson.parseToJsonElement(json))
        assertTrue(holds("""{"id":"a","isProcessing":true}"""))
        assertFalse(holds("""{"id":"a","isProcessing":false}"""))
        assertTrue(holds("""{"items":[{"id":"a"},{"id":"b","isProcessing":true}]}"""))
        assertTrue(holds("""{"job":{"status":"running","isProcessing":true},"canStartNew":false}"""))
        assertFalse(holds("null"))
    }

    @Test
    fun `the API base drops a trailing slash`() {
        assertEquals("https://teakvault.com/api", TeakConfig("https://teakvault.com/api/", "1.0.99", isDebug = false).appApiUrl)
    }

    /** The vault's end of the live socket, and the API following it. */
    private class Vault : WebSocketListener() {
        val opened = Channel<WebSocket>(Channel.UNLIMITED)
        val heard = ConcurrentLinkedQueue<String>()

        override fun onOpen(webSocket: WebSocket, response: Response) {
            opened.trySend(webSocket)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            heard += text
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }
    }

    private fun WebSocket.say(change: String) {
        send("""{"_tag":"Chunk","requestId":"1","values":[$change]}""")
    }

    private fun liveApi(vault: Vault, livePingMs: Long = 60_000, answer: (String) -> MockResponse): HttpTeakApi {
        answering { route, _ ->
            if (route == "GET /app/live") {
                MockResponse().withWebSocketUpgrade(vault).setHeader("Sec-WebSocket-Protocol", "teak-live")
            } else {
                answer(route)
            }
        }
        return HttpTeakApi(
            server.url("/api").toString(), OkHttpClient(), device, { "token_1" }, { true }, flowOf("u1"), scope,
            pollIntervalMs = 50, livePingMs = livePingMs,
        )
    }

    @Test
    fun `a view reads again for the changes it shows`() {
        val rows = teakJson.parseToJsonElement(File("../../../../packages/shared/__tests__/fixtures/liveChanges.json").readText()).jsonObject.getValue("rows").jsonArray
        rows.map { it.jsonObject }.forEach { row ->
            val query = row["query"]?.jsonObject.orEmpty().flatMap { (name, values) ->
                values.jsonArray.map { name to it.jsonPrimitive.content }
            }
            val scope = LiveScope(row.getValue("path").jsonPrimitive.content, query)
            val change = teakJson.decodeFromJsonElement<LibraryChange>(row.getValue("change"))
            assertEquals(row.getValue("shows").jsonPrimitive.boolean, scope.shows(change), row.toString())
        }
    }

    @Test
    fun `a change from the vault reads again the views that show it`() = runBlocking {
        val reads = AtomicInteger()
        val vault = Vault()
        val api = liveApi(vault) { json("""{"count":${reads.getAndIncrement()}}""") }
        val socket = withTimeout(5_000) { vault.opened.receive() }
        val asked = generateSequence { server.takeRequest(1, java.util.concurrent.TimeUnit.SECONDS) }.first { it.path == "/api/app/live" }
        assertEquals("teak-live, teak-auth.token_1", asked.getHeader("Sec-WebSocket-Protocol"))
        waitFor { vault.heard.any { "WatchLibrary" in it } }
        val view = api.subscribe(V1.getCard("a").request).produceIn(scope)
        assertEquals("""{"count":0}""", view.receive().getOrThrow().toString())

        socket.say("""{"cardIds":["b"],"tables":[],"resync":false}""")
        delay(300)
        assertEquals(1, reads.get(), "another card's change")

        socket.say("""{"cardIds":["a"],"tables":[],"resync":false}""")
        assertEquals("""{"count":1}""", withTimeout(5_000) { view.receive() }.getOrThrow().toString())
        view.cancel()
    }

    @Test
    fun `a card the vault's change brings shows without a read`() = runBlocking {
        val reads = AtomicInteger()
        val vault = Vault()
        val api = liveApi(vault) { reads.incrementAndGet(); json("""{"id":"a","title":"Read","updatedAt":5}""") }
        val socket = withTimeout(5_000) { vault.opened.receive() }
        waitFor { vault.heard.any { """"payload":{"cards":true}""" in it } }
        val view = api.subscribe(V1.getCard("a").request).produceIn(scope)
        suspend fun title() = withTimeout(5_000) { view.receive() }.getOrThrow().jsonObject.getValue("title").jsonPrimitive.content
        assertEquals("Read", title())

        socket.say("""{"cardIds":["b","a"],"resync":false,"cards":[{"id":"b","title":"Other"},{"id":"a","title":"Brought","updatedAt":6}],"deletedIds":[]}""")
        assertEquals("Brought", title())
        delay(300)
        assertEquals(1, reads.get())

        // Older than what's shown, left out, or asked for by the app: read.
        socket.say("""{"cardIds":["a"],"cards":[{"id":"a","title":"Old","updatedAt":1}],"deletedIds":[]}""")
        assertEquals("Read", title())
        socket.say("""{"cardIds":["a"],"cards":[{"id":"a","title":"Brought again","updatedAt":7}]}""")
        assertEquals("Brought again", title())
        socket.say("""{"cardIds":["a"],"cards":[],"deletedIds":[]}""")
        assertEquals("Read", title())
        assertEquals(3, reads.get())
        api.refresh()
        waitFor { reads.get() == 4 }
        view.cancel()
    }

    @Test
    fun `with the socket up, work in progress is watched, not polled`() = runBlocking {
        val reads = AtomicInteger()
        val vault = Vault()
        val api = liveApi(vault) { reads.incrementAndGet(); json("""{"job":{"status":"running","isProcessing":true}}""") }
        val socket = withTimeout(5_000) { vault.opened.receive() }
        socket.say("""{"cardIds":[],"tables":[],"resync":true}""")
        delay(200)
        val view = api.subscribe(V1.getTagOperation("op").request).produceIn(scope)

        view.receive()
        delay(300)

        assertEquals(1, reads.get())
        view.cancel()
    }

    @Test
    fun `a dropped or quiet socket opens again`() = runBlocking {
        val vault = Vault()
        liveApi(vault, livePingMs = 100) { json("{}") }

        withTimeout(5_000) { vault.opened.receive() }.close(4001, "Reconnect with a fresh credential")
        // The vault never answers this one's pings.
        withTimeout(5_000) { vault.opened.receive() }
        withTimeout(5_000) { vault.opened.receive() }
        assertTrue(LiveLibrary.PING in vault.heard)
    }

    @Test
    fun `in the background the socket is closed`() = runBlocking {
        device.foreground.value = false
        val vault = Vault()
        liveApi(vault) { json("{}") }

        assertNull(withTimeoutOrNull(300) { vault.opened.receive() })
        device.foreground.value = true
        withTimeout(5_000) { vault.opened.receive() }
        Unit
    }

    private suspend fun waitFor(condition: () -> Boolean) = withTimeout(5_000) {
        while (!condition()) delay(10)
    }
}

private const val CREATED = """{"appUrl":"https://teakvault.com/app?card=card_1","cardId":"card_1","status":"created"}"""
