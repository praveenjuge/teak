package com.praveenjuge.teak.core.data

import com.praveenjuge.teak.core.data.convex.ConvexApi
import com.praveenjuge.teak.core.data.convex.ConvexFunctions
import com.praveenjuge.teak.core.data.convex.subscribe
import com.praveenjuge.teak.core.data.repository.AccountRepository
import com.praveenjuge.teak.core.model.AuthMode
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject

/**
 * Whether this app is older than the minimum version the server last reported. While it is, queued writes
 * (the offline outbox and file uploads) wait for the updated app instead of reaching the server.
 */
class UpdateGate(private val authMode: StateFlow<AuthMode?>, private val versionName: String) {
    @Inject
    constructor(account: AccountRepository, config: TeakConfig) : this(account.authMode, config.versionName)

    val holdsWrites: Boolean
        get() = holdsWrites(authMode.value)

    /** Whether [mode], such as one just read from the server, says this version is too old to write. */
    fun holdsWrites(mode: AuthMode?): Boolean = mode?.requiresUpdate(versionName) == true

    /**
     * Asks the server for its minimum: the cached one can predate one raised while this device was offline
     * or the app wasn't running. True when writes must wait, below the minimum or when the server doesn't
     * answer within [timeoutMs].
     */
    suspend fun serverHoldsWrites(convex: ConvexApi, timeoutMs: Long = SERVER_CHECK_MS): Boolean {
        val current = withTimeoutOrNull(timeoutMs) { convex.subscribe(ConvexFunctions.getAuthMode).first() }?.getOrNull()
        return current == null || holdsWrites(current)
    }

    /**
     * Waits up to [timeoutMs] for the server's minimum (cached or live). False when it never came, so a
     * caller that is online holds its writes rather than sending them unchecked.
     */
    suspend fun awaitAuthMode(timeoutMs: Long = AUTH_MODE_WAIT_MS): Boolean =
        withTimeoutOrNull(timeoutMs) { authMode.filterNotNull().first() } != null

    companion object {
        const val AUTH_MODE_WAIT_MS = 10_000L
        const val SERVER_CHECK_MS = 10_000L
    }
}
