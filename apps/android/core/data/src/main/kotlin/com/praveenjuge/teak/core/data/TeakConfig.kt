package com.praveenjuge.teak.core.data

import java.net.URI

data class TeakConfig(
    val convexUrl: String,
    val versionName: String,
    val isDebug: Boolean,
    val workosBaseUrl: String = HOSTED_WORKOS,
    /**
     * The app API's base: Teak's edge proxy (`https://teakvault.com/api`, `APP_API_URL` in release builds),
     * which routes each account to its backend, on a domain Teak owns. Blank, the deployment's own HTTP origin.
     */
    val appApiBaseUrl: String = "",
) {
    /** Where the app API answers: [appApiBaseUrl], else the deployment's HTTP origin beside its `.convex.cloud` one. */
    val appApiUrl: String get() = appApiBaseUrl.trim().trimEnd('/').ifEmpty { appApiOrigin(convexUrl) }

    companion object {
        const val HOSTED_WORKOS = "https://api.workos.com"

        /** `.convex.site` for a `.convex.cloud` deployment, or the next port on a local backend, as Convex serves them. */
        fun appApiOrigin(convexUrl: String): String {
            val uri = runCatching { URI(convexUrl.trimEnd('/')) }.getOrNull() ?: return convexUrl
            val host = uri.host ?: return convexUrl
            return when {
                host.endsWith(".convex.cloud") ->
                    URI(uri.scheme, null, host.removeSuffix(".convex.cloud") + ".convex.site", uri.port, null, null, null).toString()
                uri.port != -1 -> URI(uri.scheme, null, host, uri.port + 1, null, null, null).toString()
                else -> convexUrl.trimEnd('/')
            }
        }
    }
}
