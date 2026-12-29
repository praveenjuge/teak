package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.Analytics
import com.praveenjuge.teak.core.data.FakeOfflineCopies
import com.praveenjuge.teak.core.data.FakeOutbox
import com.praveenjuge.teak.core.data.FakeTeakApi
import com.praveenjuge.teak.core.data.V1Answers
import com.praveenjuge.teak.core.data.api.HttpTeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.json
import com.praveenjuge.teak.core.data.notFound
import com.praveenjuge.teak.core.data.offline.OutboxItem
import com.praveenjuge.teak.core.data.param
import com.praveenjuge.teak.core.data.params
import com.praveenjuge.teak.core.model.BulkAction
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardFieldChange
import com.praveenjuge.teak.core.model.CardSort
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.CreatedAtRange
import com.praveenjuge.teak.core.model.LibraryFilters
import com.praveenjuge.teak.core.model.LinkPrice
import com.praveenjuge.teak.core.model.RefreshOutcome
import com.praveenjuge.teak.core.model.TrashCount
import com.praveenjuge.teak.core.model.V1Wire
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DefaultCardsRepositoryTest {
    private val api = FakeTeakApi()
    private val outbox = FakeOutbox()
    private val copies = FakeOfflineCopies()
    private val repository = DefaultCardsRepository(api, outbox, copies)

    @Test
    fun `a date search sends the range and the words beside it`() = runTest {
        api.responses["listCards"] = { emptyPage() }
        repository.page(
            CardQuery(search = "figma", range = CreatedAtRange(10, 20), filters = LibraryFilters(favoritesOnly = true)),
            cursor = null,
            numItems = 20,
        ).first()
        val call = api.calls.single()
        assertEquals("/v1/cards", call.path)
        assertEquals("20", call.param("limit"))
        assertNull(call.param("cursor"))
        assertEquals("10", call.param("createdAfter"))
        assertEquals("19", call.param("createdBefore"))
        assertEquals("figma", call.param("q"))
        assertEquals("true", call.param("favorited"))
        assertEquals("metadata,processing", call.param("include"))

        repository.page(CardQuery(range = CreatedAtRange(10, 20)), cursor = "next", numItems = 20).first()
        assertNull(api.calls.last().param("q"))
        assertEquals("next", api.calls.last().param("cursor"))
    }

    @Test
    fun `style, color and hex words search as filters, as on Apple and the web`() = runTest {
        api.responses["listCards"] = { emptyPage() }
        repository.page(CardQuery(search = "minimal blue #3b82f6 posters"), cursor = null, numItems = 20).first()
        val call = api.calls.single()
        assertEquals(listOf("minimal"), call.params("style"))
        assertEquals(listOf("blue"), call.params("hue"))
        assertEquals(listOf("#3B82F6"), call.params("hex"))
        assertEquals("posters", call.param("q"))
    }

    @Test
    fun `decodes a page of cards, ignoring fields the app doesn't use`() = runTest {
        api.responses["listCards"] = {
            page(
                V1Answers.card("c1", type = "link", fields = buildJsonObject {
                    put("title", "Example")
                    put("aspectRatio", 1.5)
                    put("colors", buildJsonArray { add(buildJsonObject { put("hex", "#FF0000") }) })
                    put("somethingNew", "ignored")
                }),
                nextCursor = "abc",
            )
        }
        val page = repository.page(CardQuery(search = "design"), null, 20).first().getOrThrow()
        val card = page.page.single()
        assertEquals(CardType.Link, card.type)
        assertEquals("Example", card.title)
        assertEquals(1.5, card.aspectRatio)
        assertEquals(listOf("#FF0000"), card.colors)
        assertEquals("abc", page.continueCursor)
        assertFalse(page.isDone)
    }

    @Test
    fun `types and Favorites open with the matching newest cards, counting edits not sent yet`() = runTest {
        fun card(id: String, type: String, favorited: Boolean = false) =
            V1Answers.card(id, type, buildJsonObject { put("isFavorited", favorited) })
        api.responses["listCards"] = {
            page(card("c1", "text"), card("c2", "link", favorited = true), card("c3", "link"), card("c4", "image"), nextCursor = "abc")
        }
        repository.page(CardQuery(), null, 20).first()
        api.known = mapOf(api.calls.single() to api.responses.getValue("listCards")(api.calls.single()))
        outbox.add(listOf(OutboxItem.Edit("e1", "c4", CardFieldChange.Favorite(true))))
        fun known(filters: LibraryFilters, search: String = "") = repository.known(CardQuery(search, filters = filters), 20)

        val favorites = known(LibraryFilters(favoritesOnly = true))
        assertEquals(listOf("c2", "c4"), favorites?.page?.map { it.id })
        assertEquals(false to null, favorites?.isDone to favorites?.continueCursor)
        assertEquals(listOf("c2", "c3"), known(LibraryFilters(types = listOf(CardType.Link)))?.page?.map { it.id })
        assertEquals("abc", known(LibraryFilters.Empty)?.continueCursor)

        assertNull(known(LibraryFilters(types = listOf(CardType.Video))), "no match isn't an empty view")
        assertNull(known(LibraryFilters(favoritesOnly = true, sort = CardSort.Oldest)), "the newest don't start another order")
        assertNull(known(LibraryFilters(archivedOnly = true)))
        assertNull(known(LibraryFilters(favoritesOnly = true), search = "figma"))
    }

    @Test
    fun `the day's Revisit deck comes from the view, without cards archived offline`() = runTest {
        api.responses["dealRevisitDeck"] = {
            buildJsonObject {
                put("items", buildJsonArray { add(note("c1")); add(note("c2")) })
                put("hasMore", true)
            }
        }
        outbox.add(listOf(OutboxItem.Edit("e1", "c1", CardFieldChange.Archive(true))))
        val deck = repository.revisitDeck(
            CardQuery(search = "minimal posters", range = CreatedAtRange(10, 20), filters = LibraryFilters(favoritesOnly = true), folderId = "f1"),
            seen = listOf("c0"),
            startOver = false,
        )

        assertEquals(listOf("c2"), deck.page.map { it.id })
        assertFalse(deck.isDone)
        val call = api.calls.single()
        assertFalse(call.refreshesViews)
        val body = call.body!!.jsonObject
        assertEquals("posters", body["q"]?.jsonPrimitive?.content)
        assertEquals(listOf("minimal"), body["style"]?.jsonArray?.map { it.jsonPrimitive.content })
        assertEquals("true", body["favorited"]?.jsonPrimitive?.content)
        assertEquals("f1", body["folder"]?.jsonPrimitive?.content)
        assertEquals("10.0", body["savedFrom"]?.jsonPrimitive?.content)
        assertEquals("20.0", body["savedTo"]?.jsonPrimitive?.content)
        assertEquals(listOf("c0"), body["seen"]?.jsonArray?.map { it.jsonPrimitive.content })
        assertFalse("type" in body)
    }

    @Test
    fun `edits go out one field at a time, clearing notes with null`() = runTest {
        repository.apply(
            "c1",
            listOf(
                CardFieldChange.Notes(null),
                CardFieldChange.Tags(listOf("a")),
                CardFieldChange.RemoveAiTag("Color"),
                CardFieldChange.AddColor("#FF5500"),
                CardFieldChange.RemoveColor("#4ECDC4"),
            ),
        )
        assertEquals(List(5) { "PATCH /v1/cards/c1" }, api.calls.map { "${it.method} ${it.path}" })
        assertEquals(
            listOf(
                """{"notes":null}""",
                """{"tags":["a"]}""",
                """{"removeAiTags":["Color"]}""",
                """{"addColors":["#FF5500"]}""",
                """{"removeColors":["#4ECDC4"]}""",
            ),
            api.calls.map { it.body.toString() },
        )
    }

    @Test
    fun `saving text with a link makes a link card`() = runTest {
        api.responses["createCard"] = { V1Answers.created("new_card") }
        assertEquals("new_card", repository.createFromText("https://teakvault.com"))
        assertEquals(
            """{"cardType":"link","content":"https://teakvault.com","source":"android","url":"https://teakvault.com"}""",
            api.calls.single().body.toString(),
        )
        assertEquals("android", api.calls.single().client)
        repository.createFromText("just a note", SHARE_INTENT_SOURCE)
        assertEquals("""{"content":"just a note","source":"share_intent"}""", api.calls.last().body.toString())
        assertEquals("share_intent", api.calls.last().client)
    }

    @Test
    fun `delete forever asks for permanent, and trash is a plain delete`() = runTest {
        repository.deleteForever("c1")
        repository.moveToTrash("c2")
        repository.restore("c2")
        assertEquals(
            listOf("DELETE /v1/cards/c1 [(permanent, true)]", "DELETE /v1/cards/c2 []", "POST /v1/cards/c2/restore []"),
            api.calls.map { "${it.method} ${it.path} ${it.query}" },
        )
    }

    @Test
    fun `empty trash takes no arguments and reports how many cards it deletes`() = runTest {
        api.responses["emptyTrash"] = { V1Answers.trashCount(3) }
        assertEquals(TrashCount(3.0), repository.emptyTrash())
        assertEquals("DELETE /v1/trash", api.calls.single().let { "${it.method} ${it.path}" })
    }

    @Test
    fun `trash count follows the trash count read`() = runTest {
        api.responses["getTrashCount"] = { V1Answers.trashCount(40, more = true) }
        assertEquals(TrashCount(40.0, more = true), repository.trashCount().first().getOrThrow())
        assertEquals("/v1/trash/count", api.calls.single().path)
    }

    @Test
    fun `summaries carry archive, done, category and price`() = runTest {
        api.responses["listCards"] = {
            page(
                V1Answers.card("c1", type = "link", fields = buildJsonObject {
                    put("title", "Lamp")
                    put("isArchived", true)
                    put("completedAt", 5.0)
                    put("linkCategory", "product")
                    put("linkPrice", buildJsonObject {
                        put("amount", 24.99)
                        put("currency", "USD")
                    })
                }),
            )
        }
        val card = repository.page(CardQuery(folderId = "f1", filters = LibraryFilters(archivedOnly = true)), null, 20)
            .first().getOrThrow().page.single()
        assertEquals(true, card.archived)
        assertEquals(true, card.isDone)
        assertEquals("product", card.linkCategory)
        assertEquals(LinkPrice(24.99, "USD"), card.linkPrice)
        val call = api.calls.single()
        assertEquals("f1", call.param("folder"))
        assertEquals("only", call.param("archived"))
    }

    @Test
    fun `bulk actions go in batches of 100 and gather the failures`() = runTest {
        api.responses["bulkCards"] = { call ->
            val ids = call.json.getValue("items").jsonArray.map { it.jsonObject.getValue("cardId").jsonPrimitive.content }
            V1Answers.bulk(
                V1Wire.BulkCardOperation.AddTags,
                results = ids.mapIndexed { index, id ->
                    buildJsonObject {
                        put("index", index)
                        put("status", if (index == 0) "error" else "success")
                        put("cardId", id)
                    }
                },
                failedIds = listOf(ids.first()),
            )
        }
        val ids = (1..250).map { "c$it" }
        val result = repository.bulk(BulkAction.AddTags, ids, tags = listOf("design"))

        assertEquals(listOf(100, 100, 50), api.calls.map { it.json.getValue("items").jsonArray.size })
        assertEquals(listOf("c1", "c101", "c201"), result.failedIds)
        assertEquals(247, result.updatedIds.size)
        assertEquals("addTags", api.calls.first().json["operation"]?.jsonPrimitive?.content)
        assertEquals("""{"cardId":"c1","tags":["design"]}""", api.calls.first().json.getValue("items").jsonArray.first().toString())
    }

    @Test
    fun `unfavoriting many cards is the favorite operation set to false, and a folder takes its cards in one call`() = runTest {
        api.responses["bulkCards"] = { V1Answers.bulk(V1Wire.BulkCardOperation.Favorite) }
        api.responses["addCardsToFolder"] = { V1Answers.folderCards(listOf("c1")) }
        repository.bulk(BulkAction.Unfavorite, listOf("c1"))
        val result = repository.bulk(BulkAction.AddToFolder, listOf("c1"), folderId = "f1")

        assertEquals("""{"items":[{"cardId":"c1","isFavorited":false}],"operation":"favorite"}""", api.calls[0].body.toString())
        assertEquals("POST /v1/folders/f1/cards {\"cardIds\":[\"c1\"]}", api.calls[1].let { "${it.method} ${it.path} ${it.body}" })
        assertEquals(listOf("c1"), result.updatedIds)
    }

    @Test
    fun `a refused refresh carries the server's reason`() = runTest {
        api.responses["refreshCard"] = {
            throw TeakException("RATE_LIMITED", "This card is already refreshing. Try again in a minute.", status = 429)
        }
        assertEquals(
            RefreshOutcome.Refused("This card is already refreshing. Try again in a minute."),
            repository.refresh("c1"),
        )
        api.responses["refreshCard"] = { V1Answers.refreshQueued("c1") }
        assertEquals(RefreshOutcome.Queued, repository.refresh("c1"))
        assertEquals("POST /v1/cards/c1/refresh", api.calls.last().let { "${it.method} ${it.path}" })
    }

    @Test
    fun `archive, favorite and done each use their own request`() = runTest {
        repository.setArchived("c1", true)
        repository.setFavorite("c1", false)
        repository.setDone("c1", true)
        repository.setDone("c1", false)
        assertEquals(
            listOf(
                """PATCH /v1/cards/c1 {"isArchived":true}""",
                """PATCH /v1/cards/c1/favorite {"isFavorited":false}""",
                "POST /v1/cards/c1/done null",
                "DELETE /v1/cards/c1/done null",
            ),
            api.calls.map { "${it.method} ${it.path} ${it.body}" },
        )
    }

    @Test
    fun `offline, an edit waits in the outbox and the card shows it`() = runTest {
        api.responses["getCard"] = { note("c1") }
        api.offline = true

        repository.setFavorite("c1", true)
        repository.apply("c1", listOf(CardFieldChange.Content("Offline draft")))

        assertEquals(
            listOf(CardFieldChange.Favorite(true), CardFieldChange.Content("Offline draft")),
            outbox.items.value.map { (it as OutboxItem.Edit).change },
        )
        val card = repository.card("c1").first().getOrThrow()!!
        assertEquals(true, card.favorited)
        assertEquals("Offline draft", card.content)
    }

    @Test
    fun `a new edit waits behind ones still in the outbox, so they reach the server in order`() = runTest {
        outbox.add(listOf(OutboxItem.Edit("e1", "c1", CardFieldChange.Archive(true))))

        repository.setArchived("c1", false)

        assertTrue(api.calls.isEmpty())
        assertEquals(listOf(CardFieldChange.Archive(true), CardFieldChange.Archive(false)), outbox.pendingEdits.value["c1"])
    }

    @Test
    fun `a waiting edit takes a card out of a view it no longer belongs in`() = runTest {
        api.responses["listCards"] = { page(note("c1"), note("c2")) }
        outbox.add(
            listOf(
                OutboxItem.Edit("e1", "c1", CardFieldChange.MoveToTrash),
                OutboxItem.Edit("e2", "c2", CardFieldChange.Favorite(true)),
            ),
        )

        val page = repository.page(CardQuery(), null, 20).first().getOrThrow().page

        assertEquals(listOf("c2"), page.map { it.id })
        assertEquals(true, page.single().isFavorited)
    }

    @Test
    fun `offline, a bulk archive waits as one edit per card and adding tags fails`() = runTest {
        api.offline = true

        val result = repository.bulk(BulkAction.Archive, listOf("c1", "c2"))

        assertEquals(listOf("c1", "c2"), result.updatedIds)
        assertEquals(setOf("c1", "c2"), outbox.pendingEdits.value.keys)
        val failure = assertFailsWith<TeakException> { repository.bulk(BulkAction.AddTags, listOf("c1"), tags = listOf("a")) }
        assertEquals(TeakException.OFFLINE, failure.code)
    }

    @Test
    fun `offline, saved text waits and has no card id yet`() = runTest {
        api.offline = true

        assertNull(repository.createFromText("https://example.com"))
        assertEquals(listOf("https://example.com"), outbox.items.value.map { (it as OutboxItem.CreateText).text })
    }

    @Test
    fun `a save the card limit refuses reports card_limit_reached and still fails`() = runTest {
        val events = mutableListOf<Pair<String, Map<String, Any>>>()
        Analytics.recorder = { event, properties -> events += event to properties }
        try {
            api.responses["createCard"] = {
                throw TeakException(TeakException.CARD_LIMIT_REACHED, "Card limit reached")
            }
            val failure = assertFailsWith<TeakException> { repository.createFromText("Note") }
            assertEquals(TeakException.CARD_LIMIT_REACHED, failure.code)
            api.responses["createCard"] = { throw TeakException(TeakException.RATE_LIMITED, "Slow down") }
            assertFailsWith<TeakException> { repository.createFromText("Another") }
            assertEquals(listOf("card_limit_reached" to mapOf<String, Any>("source" to "android")), events)
        } finally {
            Analytics.recorder = null
        }
    }

    @Test
    fun `a save whose connection drops mid-call fails instead of waiting, as the server may have it`() = runTest {
        api.dropsMidCall = true

        val failure = assertFailsWith<TeakException> { repository.createFromText("Note") }

        assertEquals(TeakException.OFFLINE, failure.code)
        assertTrue(outbox.items.value.isEmpty())
    }

    @Test
    fun `a kept card shows before the server answers, and the server's copy replaces it`() = runTest {
        copies.keep(kept("c1", content = "Kept"))
        api.responses["getCard"] = { note("c1", content = "Live") }

        val shown = repository.card("c1").take(2).toList().map { it.getOrThrow()?.content }

        assertEquals(listOf("Kept", "Live"), shown)
        assertEquals("Live", copies.card("c1")?.content)
        assertEquals("/v1/cards/c1 includeTrashed=true", api.calls.last().let { "${it.path} includeTrashed=${it.param("includeTrashed")}" })
    }

    @Test
    fun `a kept card the server says is gone, or that's deleted forever, loses its copy`() = runTest {
        copies.keep(kept("c1"))
        copies.keep(kept("c2"))
        copies.keep(kept("c3").copy(isDeleted = true))
        api.responses["getCard"] = { throw notFound() }
        api.responses["emptyTrash"] = { V1Answers.trashCount(1) }

        repository.card("c1").take(2).toList()
        repository.deleteForever("c2")
        repository.emptyTrash()

        assertTrue(copies.kept.value.isEmpty())
    }

    @Test
    fun `emptying Trash keeps the copy of a kept card restored elsewhere`() = runTest {
        copies.keep(kept("c1").copy(isDeleted = true))
        api.responses["getCard"] = { note("c1", content = "Restored") }
        api.responses["emptyTrash"] = { V1Answers.trashCount(0) }

        repository.emptyTrash()

        assertEquals(setOf("c1"), copies.kept.value)
        assertEquals("Restored", copies.card("c1")?.content)
    }

    @Test
    fun `a read the server refuses before sign-in keeps the copy`() = runTest {
        copies.keep(kept("c1"))
        api.responses["getCard"] = { throw HttpTeakApi.failure(401, """{"code":"UNAUTHORIZED","error":"Invalid or expired access token"}""") }

        val shown = repository.card("c1").take(2).toList()

        assertEquals("Note", shown.first().getOrThrow()?.content)
        assertTrue(shown.last().isFailure)
        assertEquals(setOf("c1"), copies.kept.value)
    }

    @Test
    fun `a card from v1 reads into the app's card`() = runTest {
        api.responses["getCard"] = {
            V1Answers.card("c1", type = "image", fields = buildJsonObject {
                put("createdAt", 5.0)
                put("isDeleted", true)
                put("metadataTitle", "Mine")
                put("metadataTitleEdited", true)
                put("fileName", "a.jpg")
                put("mimeType", "image/jpeg")
                put("fileDuration", JsonNull)
                put("imageExif", buildJsonObject { put("make", "Fujifilm") })
                put("linkPreviewTitle", "Page")
                put("linkFacts", buildJsonArray { add(buildJsonObject { put("label", "Year"); put("value", "1999") }) })
            })
        }
        val card = repository.card("c1").first().getOrThrow()!!
        assertEquals(5.0, card.creationTime)
        assertTrue(card.deleted)
        assertEquals(true, card.metadataTitleEdited)
        assertEquals("a.jpg", card.fileMetadata?.fileName)
        assertEquals("Fujifilm", card.fileMetadata?.exif?.make)
        assertEquals("success", card.metadata?.linkPreview?.status)
        assertEquals("Page", card.metadata?.linkPreview?.title)
        assertEquals("1999", card.metadata?.linkCategory?.facts?.single()?.value)
    }

    private fun note(id: String, content: String = "Note") =
        V1Answers.card(id, fields = buildJsonObject { put("content", content) })

    private fun kept(id: String, content: String = "Note") = Card(id = id, creationTime = 1.0, type = CardType.Text, content = content)

    private fun page(vararg cards: JsonObject, nextCursor: String? = null) = V1Answers.page(*cards, nextCursor = nextCursor)

    private fun emptyPage() = page()
}
