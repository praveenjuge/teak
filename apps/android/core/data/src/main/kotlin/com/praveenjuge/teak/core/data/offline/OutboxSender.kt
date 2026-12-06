package com.praveenjuge.teak.core.data.offline

import android.util.Log
import com.praveenjuge.teak.core.data.UpdateGate
import com.praveenjuge.teak.core.data.api.AppApi
import com.praveenjuge.teak.core.data.api.AppFunctions
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.api.isRetryable
import com.praveenjuge.teak.core.data.api.mutation
import com.praveenjuge.teak.core.data.repository.textCardArgs
import com.praveenjuge.teak.core.model.PendingEdits
import java.io.IOException
import javax.inject.Inject

/**
 * Sends the [Outbox]'s writes in the order they were made, for the signed-in account. A write that can go
 * through later stays for the next run; one the server refuses is dropped. While this version is older than
 * the server's minimum, or the server hasn't said what it is, every write stays queued for an app that may
 * send it.
 */
class OutboxSender @Inject constructor(
    private val outbox: Outbox,
    private val api: AppApi,
    private val copies: OfflineCopies,
    private val gate: UpdateGate,
) {
    enum class Outcome { Done, Retry }

    suspend fun sendAll(owner: String): Outcome {
        // Asked of the server on every run: the cached minimum can predate one raised while this device was offline.
        if (gate.serverHoldsWrites(api)) return Outcome.Retry
        while (true) {
            val next = outbox.next() ?: return Outcome.Done
            // Checked before every send, so a minimum raised mid-run keeps the rest queued.
            if (gate.holdsWrites) return Outcome.Retry
            if (next.ownerId == owner) {
                try {
                    send(next)
                } catch (e: TeakException) {
                    if (e.isRetryable) return Outcome.Retry
                    // The server refused it (the card is gone, a bad value): sending it again won't help.
                    Log.w(TAG, "Dropped a write the server refused: ${e.code}", e)
                }
            }
            // A write another account made never goes into this one.
            outbox.remove(next.id)
        }
    }

    private suspend fun send(item: OutboxItem) {
        when (item) {
            is OutboxItem.Edit -> {
                api.mutation(AppFunctions.updateCardField, item.change.args(item.cardId))
                keepInCopy(item)
            }
            is OutboxItem.CreateText -> api.mutation(AppFunctions.createCard, textCardArgs(item.text, item.source))
        }
    }

    /** A kept card has no live query while the app is closed, so a sent edit goes into its copy here. */
    private suspend fun keepInCopy(edit: OutboxItem.Edit) {
        val now = System.currentTimeMillis().toDouble()
        try {
            copies.edit(edit.cardId) { kept -> PendingEdits.apply(kept, listOf(edit.change), now) }
        } catch (e: IOException) {
            Log.w(TAG, "Couldn't update a kept card", e)
        }
    }

    private companion object {
        const val TAG = "TeakOutbox"
    }
}
