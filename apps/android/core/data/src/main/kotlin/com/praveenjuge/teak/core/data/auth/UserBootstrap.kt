package com.praveenjuge.teak.core.data.auth

import com.praveenjuge.teak.core.data.TeakConfig
import com.praveenjuge.teak.core.data.api.AppFunctions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

interface UserBootstrap {
    /**
     * Returns normally once the account is ready; throws [SignInException] with a message to show. [authMethod] is
     * WorkOS's `authentication_method` from the code exchange, for a new account's `user_signed_up`.
     */
    suspend fun ensureUser(accessToken: String, authMethod: String? = null)
}

@Singleton
class DefaultUserBootstrap @Inject constructor(
    private val httpClient: OkHttpClient,
    private val config: TeakConfig,
) : UserBootstrap {
    override suspend fun ensureUser(accessToken: String, authMethod: String?) {
        val signup = buildJsonObject {
            put("platform", "android")
            authMethod?.let { put("authMethod", it) }
        }
        val result = call(accessToken, AppFunctions.ensureUserWithSignup.name, signup)
        when (result["status"]?.jsonPrimitive?.content) {
            "ok" -> return
            "verify_email" -> throw SignInException.verifyEmail()
            "frozen" -> throw SignInException.signupsPaused()
            else -> throw SignInException.vaultUnavailable()
        }
    }

    /** The mutation's result over the app API. */
    private suspend fun call(accessToken: String, name: String, args: JsonObject): JsonObject = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url("${config.appApiUrl.trimEnd('/')}/app/${name.replace(':', '/')}")
            .header("Authorization", "Bearer $accessToken")
            .post(args.toString().toRequestBody("application/json".toMediaType()))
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
