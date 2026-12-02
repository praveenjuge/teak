package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Runs the rows in `appVersions.json`, which `packages/convex/__tests__/shared/appVersions.test.ts` runs too. */
class AppVersionTest {
    @Serializable
    private data class Row(val current: String, val minimum: String, val below: Boolean)

    @Serializable
    private data class Rows(val below: List<Row>)

    private val rows = Fixtures.load<Rows>("appVersions")

    @Test
    fun `asks for an update when the backend would`() {
        for (row in rows.below) {
            assertEquals(row.below, AppVersion.isBelow(row.current, row.minimum), "${row.current} against ${row.minimum}")
        }
    }

    @Test
    fun `reads the minimum from the auth mode, and never blocks without one`() {
        val current = Fixtures.json.decodeFromString<AuthMode>(
            """{"primary":"workos","signupsDisabled":false,"accountChangesPaused":false,"authKitClientId":"client_1",
               "minimumAppVersions":{"android":"1.0.98","apple":"1.0.0"}}""",
        )
        assertTrue(current.requiresUpdate("1.0.97"))
        assertFalse(current.requiresUpdate("1.0.98"))
        val older = Fixtures.json.decodeFromString<AuthMode>("""{"primary":"workos","signupsDisabled":false}""")
        assertFalse(older.requiresUpdate("0.0.1"))
    }
}
