package com.praveenjuge.teak.core.data.api

import com.praveenjuge.teak.core.model.FOLDER_ERROR_MESSAGES
import com.praveenjuge.teak.core.model.MAX_FILES_PER_UPLOAD
import com.praveenjuge.teak.core.model.MAX_PINNED_CARDS
import com.praveenjuge.teak.core.model.MAX_TAG_NAME_LENGTH
import com.praveenjuge.teak.core.model.UiText
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import java.io.IOException

/** The `Teak-Client` every call from the app names. */
const val ANDROID_CLIENT = "android"

/** The `Teak-Client` of calls made from the system share sheet. */
const val SHARE_INTENT_CLIENT = "share_intent"

/**
 * One call to Teak's public API, `/v1`: its OpenAPI [operation] (`getCard`), [method], the [path] with its
 * parameters filled in (`/v1/cards/abc`), the query string and a JSON body. [client] goes out as `Teak-Client`.
 */
data class V1Request(
    val operation: String,
    val method: String,
    val path: String,
    val query: List<Pair<String, String>> = emptyList(),
    val body: JsonElement? = null,
    val client: String = ANDROID_CLIENT,
    /** A write that changes nothing a view shows leaves them as they are. */
    val refreshesViews: Boolean = true,
)

/** Teak's backend: live views of its reads, and writes. [HttpTeakApi] reaches it over `/v1`. */
interface TeakApi {
    /** A live view of a read: it reads again whenever something may have changed it. */
    fun subscribe(request: V1Request): Flow<Result<JsonElement>>

    /** A write, after the ones before it; then every live view reads again. */
    suspend fun write(request: V1Request): JsonElement

    /** Whether the device has a network to reach the server over. */
    val isConnected: Flow<Boolean>

    val connectedNow: Boolean

    /** Whether calls are signed in as the account at this moment. */
    val authenticatedNow: Boolean
}

/**
 * A failure to show a person. [message] stays English for logs; [text] is what to show: the catalog's
 * words for a known [code], else the server's message as it is.
 */
class TeakException(
    val code: String?,
    message: String,
    cause: Throwable? = null,
    val text: UiText = code?.let(::textFor) ?: textForFolderMessage(message) ?: UiText.verbatim(message),
    /** The HTTP status the server refused with, when it did. */
    val status: Int? = null,
) : Exception(message, cause) {
    val isNotFound: Boolean get() = status == 404
    companion object {
        const val CARD_LIMIT_REACHED = "CARD_LIMIT_REACHED"
        const val FILE_TOO_LARGE = "FILE_TOO_LARGE"
        const val RATE_LIMITED = "RATE_LIMITED"
        const val UNSUPPORTED_TYPE = "UNSUPPORTED_TYPE"
        const val OFFLINE = "OFFLINE"
        const val PIN_LIMIT_REACHED = "PIN_LIMIT_REACHED"

        /**
         * The web's text for a code the backend throws (`errors.<group>.<CODE>`), as Apple's
         * `TeakError.localizedMessage` maps them. Codes more than one group throws with different words
         * (`NOT_FOUND`, `RATE_LIMITED`, `EMPTY_NAME`, `NAME_TOO_LONG`), and ones whose limit the app
         * doesn't know, keep the server's message.
         */
        fun textFor(code: String): UiText? = when (code) {
            OFFLINE -> UiText.of("native.errors.offline")
            CARD_LIMIT_REACHED -> UiText.of("errors.cards.CARD_LIMIT_REACHED")
            PIN_LIMIT_REACHED -> UiText.of("native.actions.pinLimit", count = MAX_PINNED_CARDS)
            "CONTENT_TOO_LARGE" -> UiText.of("errors.cards.CONTENT_TOO_LARGE")
            "INVALID_UTF8" -> UiText.of("errors.cards.INVALID_UTF8")
            FILE_TOO_LARGE -> UiText.of("errors.cards.FILE_TOO_LARGE")
            "TOO_MANY_FILES" -> UiText.of("errors.cards.TOO_MANY_FILES", MAX_FILES_PER_UPLOAD.toString())
            UNSUPPORTED_TYPE -> UiText.of("errors.cards.UNSUPPORTED_TYPE")
            "TYPE_MISMATCH" -> UiText.of("errors.cards.TYPE_MISMATCH")
            "DUPLICATE_NAME" -> UiText.of("errors.folders.DUPLICATE_NAME")
            "EMPTY_QUERY" -> UiText.of("errors.folders.EMPTY_QUERY")
            "SMART_FOLDER_IN_QUERY" -> UiText.of("errors.folders.SMART_FOLDER_IN_QUERY")
            "SMART_FOLDER_MEMBERSHIP" -> UiText.of("errors.folders.SMART_FOLDER_MEMBERSHIP")
            "QUERY_ON_MANUAL_FOLDER" -> UiText.of("errors.folders.QUERY_ON_MANUAL_FOLDER")
            "SMART_FOLDER_TRASH" -> UiText.of("errors.folders.SMART_FOLDER_TRASH")
            "SAME_TAG" -> UiText.of("errors.tags.SAME_TAG")
            "OPERATION_RUNNING" -> UiText.of("errors.tags.OPERATION_RUNNING")
            "OPERATION_NOT_FOUND" -> UiText.of("errors.tags.OPERATION_NOT_FOUND")
            "TAG_TOO_LONG" -> UiText.of("errors.cardTags.TAG_TOO_LONG", MAX_TAG_NAME_LENGTH.toString())
            "IN_PROGRESS" -> UiText.of("errors.pdfs.IN_PROGRESS")
            "NO_PDF" -> UiText.of("errors.pdfs.NO_PDF")
            "TRASHED" -> UiText.of("errors.pdfs.TRASHED")
            "UNSUPPORTED_LOCALE" -> UiText.of("errors.settings.UNSUPPORTED_LOCALE")
            else -> null
        }

        /**
         * A folder error the server sends in English with a general code (`INVALID_INPUT`, `CONFLICT`), matched by
         * its words as the web's `byEnglishMessage` does. A limit in it, like "at most 500 characters", carries over.
         */
        fun textForFolderMessage(message: String): UiText? {
            val code = FOLDER_ERROR_MESSAGES.entries.firstOrNull { it.value == message }?.key ?: return null
            val limit = Regex("""\d+""").find(message)?.value
            return if (limit != null) UiText.of("errors.folders.$code", limit) else UiText.of("errors.folders.$code")
        }
    }
}

internal val teakJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

internal const val GENERIC_FAILURE = "Something went wrong. Please try again."

fun Throwable.teakText(fallback: UiText): UiText = (this as? TeakException)?.text ?: fallback

fun Throwable.toTeakException(): Throwable = when (this) {
    is TeakException -> this
    is IOException -> offlineException(this)
    else -> this
}

fun offlineException(cause: Throwable? = null) = TeakException(TeakException.OFFLINE, "Check your connection and try again.", cause)

val Throwable.isOffline: Boolean get() = (this as? TeakException)?.code == TeakException.OFFLINE

/**
 * A write that can go through later unchanged: Teak was offline, the session wasn't signed in to the server yet, the
 * server asked to slow down, or it was too busy to take the write (two writes to the same rows at once).
 */
val Throwable.isRetryable: Boolean
    get() = (this as? TeakException)?.code in RETRYABLE_CODES

private val RETRYABLE_CODES = setOf(TeakException.OFFLINE, TeakException.RATE_LIMITED, "UNAUTHENTICATED", "SERVICE_UNAVAILABLE")

internal fun JsonElement.objectOrNull(): JsonObject? = this as? JsonObject

internal fun JsonObject.string(key: String): String? =
    (get(key) as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull

internal fun JsonElement.asObject(): JsonObject = jsonObject

