package com.praveenjuge.teak.core.data.auth

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.inject.Inject
import javax.inject.Named
import javax.inject.Singleton

interface WorkOsAuthApi {
    fun startSignIn(clientId: String, method: SignInMethod): Pair<String, PendingSignIn>

    suspend fun exchangeCode(pending: PendingSignIn, code: String): AuthSession

    /** Throws [InvalidRefreshTokenException] when WorkOS rejects the token, [IOException] when offline. */
    suspend fun refresh(clientId: String, refreshToken: String): AuthSession
}

@Singleton
class DefaultWorkOsAuthApi @Inject constructor(
    private val httpClient: OkHttpClient,
    @Named(WORKOS_BASE_URL) private val baseUrl: String,
) : WorkOsAuthApi {
    override fun startSignIn(clientId: String, method: SignInMethod): Pair<String, PendingSignIn> {
        val pending = PendingSignIn(clientId, codeVerifier = randomToken(), state = randomToken())
        val url = baseUrl.toHttpUrl().newBuilder()
            .addPathSegments("user_management/authorize")
            .addQueryParameter("client_id", clientId)
            .addQueryParameter("redirect_uri", REDIRECT_URI)
            .addQueryParameter("response_type", "code")
            .addQueryParameter("state", pending.state)
            .addQueryParameter("code_challenge", codeChallenge(pending.codeVerifier))
            .addQueryParameter("code_challenge_method", "S256")
            .addQueryParameter("provider", method.provider)
            .apply { method.screenHint?.let { addQueryParameter("screen_hint", it) } }
            .build()
        return url.toString() to pending
    }

    override suspend fun exchangeCode(pending: PendingSignIn, code: String): AuthSession = try {
        authenticate(pending.clientId) {
            put("grant_type", "authorization_code")
            put("code", code)
            put("code_verifier", pending.codeVerifier)
        }
    } catch (e: InvalidRefreshTokenException) {
        throw SignInException.signInFailed(e)
    } catch (e: IOException) {
        throw SignInException.connectFailed(e)
    }

    override suspend fun refresh(clientId: String, refreshToken: String): AuthSession =
        authenticate(clientId) {
            put("grant_type", "refresh_token")
            put("refresh_token", refreshToken)
        }

    private suspend fun authenticate(clientId: String, fields: JsonObjectBuilder.() -> Unit): AuthSession =
        withContext(Dispatchers.IO) {
            val body = buildJsonObject {
                put("client_id", clientId)
                fields()
            }.toString().toRequestBody(JSON)
            val request = Request.Builder()
                .url("${baseUrl.trimEnd('/')}/user_management/authenticate")
                .post(body)
                .build()
            httpClient.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (text.length > MAX_RESPONSE) throw SignInException.signInFailed()
                if (!response.isSuccessful) {
                    val error = runCatching {
                        val root = Json.parseToJsonElement(text).jsonObject
                        root["error"]?.jsonPrimitive?.content ?: root["code"]?.jsonPrimitive?.content
                    }.getOrNull()
                    if (response.code == 401 || error == "invalid_grant" || error == "invalid_refresh_token") {
                        throw InvalidRefreshTokenException()
                    }
                    throw IOException("WorkOS authenticate failed with status ${response.code} ($error)")
                }
                SessionParser.parseResponse(clientId, text)
            }
        }

    companion object {
        const val WORKOS_BASE_URL = "workosBaseUrl"
        const val REDIRECT_URI = "teak://auth/callback"
        const val UNABLE_TO_SIGN_IN = "Unable to complete sign-in. Please try again."
        private const val MAX_RESPONSE = 64 * 1024
        private val JSON = "application/json".toMediaType()
        private val secureRandom = SecureRandom()

        private fun randomToken() = base64Url(ByteArray(32).also(secureRandom::nextBytes))

        /** The PKCE S256 challenge (RFC 7636) for [verifier]. */
        internal fun codeChallenge(verifier: String) =
            base64Url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))

        private fun base64Url(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
