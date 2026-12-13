package com.praveenjuge.teak.core.data.offline

import android.util.Log
import com.praveenjuge.teak.core.data.UpdateGate
import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.api.isRetryable
import com.praveenjuge.teak.core.data.api.send
import com.praveenjuge.teak.core.data.repository.textCardCall
import com.praveenjuge.teak.core.model.PendingEdits
import java.io.IOException
import javax.inject.Inject

class OutboxSender @Inject constructor(
    private val outbox: Outbox,
    private val api: TeakApi,
    private val copies: OfflineCopies,
    private val gate: UpdateGate,
) {
    enum class Outcome { Done, Retry }

    suspend fun sendAll(owner: String): Outcome {
        if (gate.serverHoldsWrites(api)) return Outcome.Retry
        while (true) {
            val next = outbox.next() ?: return Outcome.Done
            if (gate.holdsWrites) return Outcome.Retry
            if (next.ownerId == owner) {
                try {
                    send(next)
                } catch (e: TeakException) {
                    if (e.isRetryable) return Outcome.Retry
                    Log.w(TAG, "Dropped a write the server refused: ${e.code}", e)
                }
            }
            outbox.remove(next.id)
        }
    }

    private suspend fun send(item: OutboxItem) {
        when (item) {
            is OutboxItem.Edit -> {
                api.send(V1.editCard(item.cardId, item.change))
                keepInCopy(item)
            }
            is OutboxItem.CreateText -> api.send(textCardCall(item.text, item.source))
        }
    }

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
