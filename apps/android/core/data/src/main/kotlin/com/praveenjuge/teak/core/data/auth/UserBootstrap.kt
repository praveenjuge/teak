package com.praveenjuge.teak.core.data.auth

import com.praveenjuge.teak.core.data.TeakConfig
import com.praveenjuge.teak.core.data.api.HttpTeakApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

interface UserBootstrap {
    suspend fun ensureUser(accessToken: String, authMethod: String? = null)
}

@Singleton
class DefaultUserBootstrap @Inject constructor(
    private val httpClient: OkHttpClient,
    private val config: TeakConfig,
) : UserBootstrap {
    override suspend fun ensureUser(accessToken: String, authMethod: String?) {
        val result = call(accessToken, authMethod)
        when (result["status"]?.jsonPrimitive?.content) {
            "ok" -> return
            "verify_email" -> throw SignInException.verifyEmail()
            "frozen" -> throw SignInException.signupsPaused()
            else -> throw SignInException.vaultUnavailable()
        }
    }

    private suspend fun call(accessToken: String, authMethod: String?): JsonObject = withContext(Dispatchers.IO) {
        val bootstrap = HttpTeakApi.bootstrapRequest(authMethod)
        val request = Request.Builder()
            .url(HttpTeakApi.urlFor(config.appApiUrl.toHttpUrl(), bootstrap))
            .header("Authorization", "Bearer $accessToken")
            .header(HttpTeakApi.TEAK_CLIENT_HEADER, bootstrap.client)
            .method(bootstrap.method, HttpTeakApi.requestBody(bootstrap))
            .build()
        try {
            httpClient.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) throw SignInException.vaultUnavailable()
                Json.parseToJsonElement(text).jsonObject
            }
        } catch (e: IOException) {
            throw SignInException.connectFailed(e)
        } catch (e: IllegalArgumentException) {
            throw SignInException.vaultUnavailable(e)
        }
    }

    companion object {
        const val UNABLE_TO_OPEN_VAULT = "Unable to open your vault. Please try again or contact support."
    }
}
