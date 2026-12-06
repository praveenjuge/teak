package com.praveenjuge.teak.core.data.auth

import com.praveenjuge.teak.core.data.TeakConfig
import com.praveenjuge.teak.core.model.SIGNUPS_PAUSED_MESSAGE
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class DefaultUserBootstrapTest {
    private val server = MockWebServer().apply { start() }
    // A local backend serves the app API on the port after its own, so the config names the one before the server's.
    private val bootstrap = DefaultUserBootstrap(OkHttpClient(), TeakConfig("http://${server.hostName}:${server.port}", "1.0.0", true))

    @After fun tearDown() = server.shutdown()

    private fun respond(value: String) = server.enqueue(MockResponse().setBody(value))

    @Test
    fun `opens the vault with one call that says where the signup came from`() = runTest {
        respond("""{"status":"ok","teakUserId":"teak_1"}""")
        bootstrap.ensureUser("token", "GoogleOAuth")
        val first = server.takeRequest()
        assertEquals("/app/workosBootstrap/ensureUserWithSignup", first.path)
        assertEquals("Bearer token", first.getHeader("Authorization"))
        assertEquals("""{"platform":"android","authMethod":"GoogleOAuth"}""", first.body.readUtf8())
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `falls back to ensureUser on a backend that predates the signup call`() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"code":"NOT_FOUND","error":"Not found"}"""))
        respond("""{"status":"ok","teakUserId":"teak_1"}""")
        bootstrap.ensureUser("token", "Password")
        server.takeRequest()
        val fallback = server.takeRequest()
        assertEquals("/app/workosBootstrap/ensureUser", fallback.path)
        assertEquals("{}", fallback.body.readUtf8())
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `any other server error fails the sign-in without falling back`() = runTest {
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"code":"INTERNAL_ERROR","error":"Something went wrong"}"""))
        assertEquals(
            DefaultUserBootstrap.UNABLE_TO_OPEN_VAULT,
            assertFailsWith<SignInException> { bootstrap.ensureUser("t") }.message,
        )
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `explains unverified emails and frozen sign-ups`() = runTest {
        respond("""{"status":"verify_email"}""")
        assertEquals(
            "Verify your email before opening your vault.",
            assertFailsWith<SignInException> { bootstrap.ensureUser("t") }.message,
        )
        respond("""{"status":"frozen"}""")
        assertEquals(SIGNUPS_PAUSED_MESSAGE, assertFailsWith<SignInException> { bootstrap.ensureUser("t") }.message)
    }

    @Test
    fun `a quarantined account is a generic failure, not retried`() = runTest {
        respond("""{"status":"quarantined","reason":"external_id_mismatch"}""")
        assertEquals(
            DefaultUserBootstrap.UNABLE_TO_OPEN_VAULT,
            assertFailsWith<SignInException> { bootstrap.ensureUser("t") }.message,
        )
        assertEquals(1, server.requestCount)
    }
}
