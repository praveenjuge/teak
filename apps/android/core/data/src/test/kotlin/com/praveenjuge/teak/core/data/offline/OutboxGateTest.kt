package com.praveenjuge.teak.core.data.offline

import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.data.auth.SessionUser
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

/** The outbox worker sends only for a signed-in account, and only once the device is online. */
@OptIn(ExperimentalCoroutinesApi::class)
class OutboxGateTest {
    private val user = SessionUser(id = "user_1", email = "a@example.org", emailVerified = true, name = "A")

    @Test
    fun `waits while signed out or offline, then gives the account that's signed in`() = runTest(UnconfinedTestDispatcher()) {
        val session = MutableStateFlow<SessionState>(SessionState.Loading)
        val online = MutableStateFlow(false)
        val owner = async { signedInOnline(session, online) }

        session.value = SessionState.SignedOut
        online.value = true
        assertFalse(owner.isCompleted, "online, but no one is signed in")

        online.value = false
        session.value = SessionState.SignedIn(user)
        assertFalse(owner.isCompleted, "signed in, but offline")

        online.value = true
        assertEquals("user_1", owner.await())
    }
}
