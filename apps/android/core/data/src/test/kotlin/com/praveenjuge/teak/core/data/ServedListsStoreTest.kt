package com.praveenjuge.teak.core.data

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.praveenjuge.teak.core.data.api.teakJson
import com.praveenjuge.teak.core.data.auth.AuthSession
import com.praveenjuge.teak.core.data.auth.Clock
import com.praveenjuge.teak.core.data.auth.PendingSignIn
import com.praveenjuge.teak.core.data.auth.SessionManager
import com.praveenjuge.teak.core.data.auth.SignInMethod
import com.praveenjuge.teak.core.data.auth.UserBootstrap
import com.praveenjuge.teak.core.data.auth.WorkOsAuthApi
import com.praveenjuge.teak.core.model.ServedLists
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNull

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class ServedListsStoreTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val server = MockWebServer().apply { start() }
    private var now = 1_000_000_000L

    private object NoAuthApi : WorkOsAuthApi {
        override fun startSignIn(clientId: String, method: SignInMethod) = error("unused")
        override suspend fun exchangeCode(pending: PendingSignIn, code: String): AuthSession = error("unused")
        override suspend fun refresh(clientId: String, refreshToken: String): AuthSession = error("unused")
    }

    private object NoBootstrap : UserBootstrap {
        override suspend fun ensureUser(accessToken: String, authMethod: String?) = Unit
    }

    private object Device : DeviceState {
        override val online = MutableStateFlow(true)
        override val foreground = MutableStateFlow(true)
    }

    @After
    fun tearDown() {
        server.shutdown()
        ServedLists.use(ServedLists.builtIn)
        File(context.noBackupFilesDir, ServedListsStore.FILE_NAME).delete()
    }

    private fun TestScope.store() = ServedListsStore(
        context,
        TeakConfig(server.url("/api/").toString(), "1.0.0", isDebug = false),
        OkHttpClient(),
        { now },
        Device,
        SessionManager(InMemorySessionStore(), NoAuthApi, NoBootstrap, backgroundScope, Clock { now }),
    )

    private val zine = ServedLists.builtIn.copy(cardTypeAliases = mapOf("zine" to "document"))

    private fun answer(lists: ServedLists = zine) = MockResponse().setHeader("ETag", "\"a\"").setBody(
        teakJson.encodeToString(ServedLists.serializer(), lists).dropLast(1) + ""","version":"1","fileFormats":[{"id":"png"}]}""",
    )

    @Test
    fun `served lists are used and kept for the next start`() = runTest {
        server.enqueue(answer())
        store().refresh()
        assertEquals(zine, ServedLists.current)
        assertEquals("/api/client-lists/v1.json", server.takeRequest().path)
        assertEquals(zine, store().saved()?.lists)
    }

    @Test
    fun `asks again only when old, and keeps an unchanged answer`() = runTest {
        server.enqueue(answer())
        server.enqueue(MockResponse().setResponseCode(304))
        store().refresh()
        store().refresh()
        assertEquals(1, server.requestCount)
        assertNull(server.takeRequest().getHeader("If-None-Match"))
        now += ServedListsStore.FRESH_FOR_MS
        store().refresh()
        store().refresh()
        assertEquals(2, server.requestCount)
        assertEquals("\"a\"", server.takeRequest().getHeader("If-None-Match"))
        assertEquals(zine, store().saved()?.lists)
    }

    @Test
    fun `a failure keeps the lists and tries sooner`() = runTest {
        server.enqueue(answer())
        server.enqueue(MockResponse().setResponseCode(500))
        server.enqueue(MockResponse().setResponseCode(304))
        store().refresh()
        now += ServedListsStore.FRESH_FOR_MS
        store().refresh()
        store().refresh()
        assertEquals(2, server.requestCount)
        now += ServedListsStore.RETRY_AFTER_MS
        store().refresh()
        assertEquals(3, server.requestCount)
        assertEquals(zine, ServedLists.current)
    }

    @Test
    fun `an answer this version can't read leaves the built-in lists`() = runTest {
        server.enqueue(MockResponse().setBody("""{"cardTypeAliases":["zine"]}"""))
        store().refresh()
        assertEquals(ServedLists.builtIn, ServedLists.current)
        assertNull(store().saved()?.lists)
    }
}
