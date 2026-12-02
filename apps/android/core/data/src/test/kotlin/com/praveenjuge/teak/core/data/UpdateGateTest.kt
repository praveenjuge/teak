package com.praveenjuge.teak.core.data

import com.praveenjuge.teak.core.model.AuthMode
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class UpdateGateTest {
    private fun mode(android: String?) = AuthMode(
        primary = "workos",
        signupsDisabled = false,
        minimumAppVersions = android?.let { AuthMode.MinimumAppVersions(android = it) },
    )

    private fun gate(mode: AuthMode?) = UpdateGate(MutableStateFlow(mode), "1.0.97")

    @Test
    fun `holds writes only below the server's minimum version`() {
        assertTrue(gate(mode("1.0.98")).holdsWrites)
        assertFalse(gate(mode("1.0.97")).holdsWrites)
        assertFalse(gate(mode("1.0.96")).holdsWrites)
    }

    @Test
    fun `sends writes without a minimum`() {
        assertFalse(gate(mode(null)).holdsWrites)
    }

    @Test
    fun `reads the latest auth mode on every check`() {
        val current = MutableStateFlow<AuthMode?>(mode("1.0.0"))
        val gate = UpdateGate(current, "1.0.97")
        assertFalse(gate.holdsWrites)
        current.value = mode("2.0.0")
        assertTrue(gate.holdsWrites)
    }

    @Test
    fun `waits for the server's first answer, and says when it never came`() = runBlocking {
        val current = MutableStateFlow<AuthMode?>(null)
        val gate = UpdateGate(current, "1.0.97")
        assertFalse(gate.awaitAuthMode(timeoutMs = 50), "no answer yet")
        val waiting = async { gate.awaitAuthMode(timeoutMs = 5_000) }
        current.value = mode("1.0.98")
        assertTrue(waiting.await())
        assertTrue(gate.holdsWrites)
    }
}
