package com.praveenjuge.teak.core.data.offline

import com.praveenjuge.teak.core.data.FakeTeakApi
import com.praveenjuge.teak.core.data.json
import com.praveenjuge.teak.core.data.FakeOfflineCopies
import com.praveenjuge.teak.core.data.FakeOutbox
import com.praveenjuge.teak.core.data.UpdateGate
import com.praveenjuge.teak.core.model.AuthMode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Test
import kotlin.test.assertEquals

class OutboxSenderTest {
    private val outbox = FakeOutbox()
    private val api = FakeTeakApi()

    /** The minimum the app has cached or last heard live. */
    private val cached = MutableStateFlow<AuthMode?>(null)
    private val sender = OutboxSender(outbox, api, FakeOfflineCopies(), UpdateGate(cached, "1.0.97"))

    private fun minimum(android: String) =
        AuthMode(primary = "workos", signupsDisabled = false, minimumAppVersions = AuthMode.MinimumAppVersions(android = android))

    /** What `auth:getAuthMode` answers right now. */
    private fun serverMinimum(android: String) {
        api.responses["getAuthConfig"] = {
            buildJsonObject {
                put("primary", "workos")
                put("signupsDisabled", false)
                putJsonObject("minimumAppVersions") { put("android", android) }
            }
        }
    }

    private suspend fun queue(vararg texts: String) =
        outbox.add(texts.map { OutboxItem.CreateText(id = it, text = it, ownerId = "user_1") })

    private fun sentTexts() = api.calls.filter { it.operation == "createCard" }.map { it.json["content"]?.jsonPrimitive?.content }

    @Test
    fun `sends every queued write at or above the server's minimum`() = runTest {
        serverMinimum("1.0.97")
        api.responses["createCard"] = { buildJsonObject { put("cardId", "card_1") } }
        queue("first", "second")

        assertEquals(OutboxSender.Outcome.Done, sender.sendAll("user_1"))
        assertEquals(listOf("first", "second"), sentTexts())
        assertEquals(emptyList(), outbox.items.value)
    }

    @Test
    fun `keeps every write when the server doesn't say its minimum`() = runTest {
        cached.value = minimum("1.0.0")
        queue("first")

        assertEquals(OutboxSender.Outcome.Retry, sender.sendAll("user_1"))
        assertEquals(emptyList(), sentTexts())
        assertEquals(listOf("first"), outbox.items.value.map { it.id })
    }

    @Test
    fun `keeps every write below the server's minimum, even with an older cached one`() = runTest {
        cached.value = minimum("1.0.0")
        serverMinimum("99.0.0")
        queue("first", "second")

        assertEquals(OutboxSender.Outcome.Retry, sender.sendAll("user_1"))
        assertEquals(emptyList(), sentTexts())
        assertEquals(listOf("first", "second"), outbox.items.value.map { it.id })
    }

    @Test
    fun `keeps the rest when the minimum rises mid-run`() = runTest {
        serverMinimum("1.0.97")
        cached.value = minimum("1.0.97")
        api.responses["createCard"] = {
            cached.value = minimum("2.0.0")
            buildJsonObject { put("cardId", "card_1") }
        }
        queue("first", "second", "third")

        assertEquals(OutboxSender.Outcome.Retry, sender.sendAll("user_1"))
        assertEquals(listOf("first"), sentTexts())
        assertEquals(listOf("second", "third"), outbox.items.value.map { it.id })
    }
}
