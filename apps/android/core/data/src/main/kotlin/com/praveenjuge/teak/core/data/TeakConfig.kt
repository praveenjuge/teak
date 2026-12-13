package com.praveenjuge.teak.core.data

data class TeakConfig(
    val appApiBaseUrl: String,
    val versionName: String,
    val isDebug: Boolean,
    val workosBaseUrl: String = HOSTED_WORKOS,
) {
    val appApiUrl: String get() = appApiBaseUrl.trim().trimEnd('/')

    companion object {
        const val HOSTED_WORKOS = "https://api.workos.com"
    }
}
