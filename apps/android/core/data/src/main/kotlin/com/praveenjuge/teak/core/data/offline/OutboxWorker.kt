package com.praveenjuge.teak.core.data.offline

import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.praveenjuge.teak.core.data.auth.SessionManager
import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.data.convex.ConvexApi
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import dev.convex.android.AuthState
import dev.convex.android.ConvexClientWithAuth
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Sends the [Outbox]'s writes through [OutboxSender] once the account is signed in to Teak's server over a
 * live connection.
 */
@HiltWorker
class OutboxWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val convex: ConvexApi,
    private val client: ConvexClientWithAuth<String>,
    private val sessions: SessionManager,
    private val sender: OutboxSender,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        // A run WorkManager starts with the app closed comes before the session is restored and the client signs in.
        val owner = withTimeoutOrNull(READY_TIMEOUT_MS) { signedInUser() } ?: return Result.retry()
        return when (sender.sendAll(owner)) {
            OutboxSender.Outcome.Done -> Result.success()
            OutboxSender.Outcome.Retry -> Result.retry()
        }
    }

    /** The signed-in account's user id, once the client is authenticated over a live connection. */
    private suspend fun signedInUser(): String =
        combine(sessions.state, client.authState, convex.isConnected) { session, auth, connected ->
            (session as? SessionState.SignedIn)?.user?.id?.takeIf { auth is AuthState.Authenticated<*> && connected }
        }
            .filterNotNull()
            .first()

    companion object {
        const val QUEUE = "teak-outbox"
        private const val READY_TIMEOUT_MS = 30_000L
    }
}
