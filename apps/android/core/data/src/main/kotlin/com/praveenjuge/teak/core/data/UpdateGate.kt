package com.praveenjuge.teak.core.data

import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.subscribe
import com.praveenjuge.teak.core.data.repository.AccountRepository
import com.praveenjuge.teak.core.model.AuthMode
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject

class UpdateGate(private val authMode: StateFlow<AuthMode?>, private val versionName: String) {
    @Inject
    constructor(account: AccountRepository, config: TeakConfig) : this(account.authMode, config.versionName)

    val holdsWrites: Boolean
        get() = holdsWrites(authMode.value)

    fun holdsWrites(mode: AuthMode?): Boolean = mode?.requiresUpdate(versionName) == true

    suspend fun serverHoldsWrites(api: TeakApi, timeoutMs: Long = SERVER_CHECK_MS): Boolean {
        val current = withTimeoutOrNull(timeoutMs) { api.subscribe(V1.getAuthConfig()).first() }?.getOrNull()
        return current == null || holdsWrites(current)
    }

    suspend fun awaitAuthMode(timeoutMs: Long = AUTH_MODE_WAIT_MS): Boolean =
        withTimeoutOrNull(timeoutMs) { authMode.filterNotNull().first() } != null

    companion object {
        const val AUTH_MODE_WAIT_MS = 10_000L
        const val SERVER_CHECK_MS = 10_000L
    }
}
