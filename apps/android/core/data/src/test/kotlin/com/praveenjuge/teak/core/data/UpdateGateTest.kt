package com.praveenjuge.teak.core.data

import com.praveenjuge.teak.core.model.AuthMode
import org.junit.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class UpdateGateTest {
    private fun mode(android: String?) = AuthMode(
        primary = "workos",
        signupsDisabled = false,
        minimumAppVersions = android?.let { AuthMode.MinimumAppVersions(android = it) },
    )

    @Test
    fun `holds writes only below the server's minimum version`() {
        assertTrue(UpdateGate({ mode("1.0.98") }, "1.0.97").holdsWrites)
        assertFalse(UpdateGate({ mode("1.0.97") }, "1.0.97").holdsWrites)
        assertFalse(UpdateGate({ mode("1.0.96") }, "1.0.97").holdsWrites)
    }

    @Test
    fun `sends writes before the server has answered or without a minimum`() {
        assertFalse(UpdateGate({ null }, "1.0.97").holdsWrites)
        assertFalse(UpdateGate({ mode(null) }, "1.0.97").holdsWrites)
    }

    @Test
    fun `reads the latest auth mode on every check`() {
        var current: AuthMode? = null
        val gate = UpdateGate({ current }, "1.0.97")
        assertFalse(gate.holdsWrites)
        current = mode("2.0.0")
        assertTrue(gate.holdsWrites)
    }
}
