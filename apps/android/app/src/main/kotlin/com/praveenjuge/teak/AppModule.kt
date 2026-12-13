package com.praveenjuge.teak

import com.praveenjuge.teak.core.data.TeakConfig
import dagger.BindsOptionalOf
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import java.util.Optional

interface E2ELaunch {
    val appApiUrl: String?
    val workosUrl: String?

    suspend fun adoptSession()
}

@Module
@InstallIn(SingletonComponent::class)
abstract class E2ELaunchModule {
    @BindsOptionalOf
    abstract fun e2eLaunch(): E2ELaunch
}

@Module
@InstallIn(SingletonComponent::class)
object AppModule {
    @Provides
    fun teakConfig(e2e: Optional<E2ELaunch>): TeakConfig {
        val launch = e2e.orElse(null)
        return TeakConfig(
            appApiBaseUrl = launch?.appApiUrl ?: BuildConfig.APP_API_URL,
            versionName = BuildConfig.VERSION_NAME,
            isDebug = BuildConfig.DEBUG,
            workosBaseUrl = launch?.workosUrl ?: BuildConfig.WORKOS_URL,
        )
    }
}
