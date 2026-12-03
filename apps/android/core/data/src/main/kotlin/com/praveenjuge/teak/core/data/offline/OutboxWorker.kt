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
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Sends the [Outbox]'s writes through [OutboxSender] once an account is signed in and the device is online.
 */
@HiltWorker
class OutboxWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val convex: ConvexApi,
    private val sessions: SessionManager,
    private val sender: OutboxSender,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        // A run WorkManager starts with the app closed comes before the session is restored.
        val owner = withTimeoutOrNull(READY_TIMEOUT_MS) { signedInOnline(sessions.state, convex.isConnected) }
            ?: return Result.retry()
        return when (sender.sendAll(owner)) {
            OutboxSender.Outcome.Done -> Result.success()
            OutboxSender.Outcome.Retry -> Result.retry()
        }
    }

    companion object {
        const val QUEUE = "teak-outbox"
        private const val READY_TIMEOUT_MS = 30_000L
    }
}

/** The signed-in account's user id, once someone is signed in and the device is online. */
internal suspend fun signedInOnline(session: Flow<SessionState>, online: Flow<Boolean>): String =
    combine(session, online) { state, connected -> (state as? SessionState.SignedIn)?.user?.id?.takeIf { connected } }
        .filterNotNull()
        .first()
