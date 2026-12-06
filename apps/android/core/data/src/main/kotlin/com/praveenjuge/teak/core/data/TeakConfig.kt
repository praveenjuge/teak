package com.praveenjuge.teak.core.data

data class TeakConfig(
    /**
     * The app API's base: Teak's edge proxy (`https://teakvault.com/api`, `APP_API_URL` in release builds), which
     * routes each account to its backend, on a domain Teak owns; in debug builds, the local stack's edge proxy.
     */
    val appApiBaseUrl: String,
    val versionName: String,
    val isDebug: Boolean,
    val workosBaseUrl: String = HOSTED_WORKOS,
) {
    /** Where the app API answers: [appApiBaseUrl] without a trailing slash. */
    val appApiUrl: String get() = appApiBaseUrl.trim().trimEnd('/')

    companion object {
        const val HOSTED_WORKOS = "https://api.workos.com"
    }
}
