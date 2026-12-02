package com.praveenjuge.teak.core.data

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
     * Waits up to [timeoutMs] for the server's minimum (cached or live). False when it never came, so a
     * caller that is online holds its writes rather than sending them unchecked.
     */
    suspend fun awaitAuthMode(timeoutMs: Long = AUTH_MODE_WAIT_MS): Boolean =
        withTimeoutOrNull(timeoutMs) { authMode.filterNotNull().first() } != null

    companion object {
        const val AUTH_MODE_WAIT_MS = 10_000L
    }
}
