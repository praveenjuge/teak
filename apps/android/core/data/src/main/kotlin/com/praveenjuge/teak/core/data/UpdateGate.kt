package com.praveenjuge.teak.core.data

import com.praveenjuge.teak.core.data.repository.AccountRepository
import com.praveenjuge.teak.core.model.AuthMode
import javax.inject.Inject

/**
 * Whether this app is older than the minimum version the server last reported. While it is, queued writes
 * (the offline outbox and file uploads) wait for the updated app instead of reaching the server.
 */
class UpdateGate(private val authMode: () -> AuthMode?, private val versionName: String) {
    @Inject
    constructor(account: AccountRepository, config: TeakConfig) : this({ account.authMode.value }, config.versionName)

    val holdsWrites: Boolean
        get() = authMode()?.requiresUpdate(versionName) == true
}
