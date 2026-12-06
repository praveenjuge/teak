package com.praveenjuge.teak.core.data.di

import com.praveenjuge.teak.core.data.AndroidDeviceState
import com.praveenjuge.teak.core.data.DeviceState
import com.praveenjuge.teak.core.data.TeakConfig
import com.praveenjuge.teak.core.data.auth.Clock
import com.praveenjuge.teak.core.data.auth.DefaultUserBootstrap
import com.praveenjuge.teak.core.data.auth.DefaultWorkOsAuthApi
import com.praveenjuge.teak.core.data.auth.KeystoreSessionStore
import com.praveenjuge.teak.core.data.auth.SessionManager
import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.data.auth.SessionStore
import com.praveenjuge.teak.core.data.auth.UserBootstrap
import com.praveenjuge.teak.core.data.auth.WorkOsAuthApi
import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.HttpTeakApi
import com.praveenjuge.teak.core.data.offline.DiskOfflineCopies
import com.praveenjuge.teak.core.data.offline.FileOutbox
import com.praveenjuge.teak.core.data.offline.OfflineCopies
import com.praveenjuge.teak.core.data.offline.Outbox
import com.praveenjuge.teak.core.data.prefs.DataStorePreferencesRepository
import com.praveenjuge.teak.core.data.prefs.PreferencesRepository
import com.praveenjuge.teak.core.data.repository.AccountRepository
import com.praveenjuge.teak.core.data.repository.CardsRepository
import com.praveenjuge.teak.core.data.repository.DefaultAccountRepository
import com.praveenjuge.teak.core.data.repository.DefaultLanguageRepository
import com.praveenjuge.teak.core.data.repository.DefaultCardsRepository
import com.praveenjuge.teak.core.data.repository.DefaultFoldersRepository
import com.praveenjuge.teak.core.data.repository.DefaultTagsRepository
import com.praveenjuge.teak.core.data.repository.FoldersRepository
import com.praveenjuge.teak.core.data.repository.LanguageRepository
import com.praveenjuge.teak.core.data.repository.TagsRepository
import com.praveenjuge.teak.core.data.upload.UploadRepository
import com.praveenjuge.teak.core.data.upload.WorkManagerUploadRepository
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
import javax.inject.Named
import javax.inject.Qualifier
import javax.inject.Singleton

@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class ApplicationScope

@Module
@InstallIn(SingletonComponent::class)
object DataProvidesModule {
    @Provides
    @Singleton
    @ApplicationScope
    fun applicationScope(): CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @Provides
    @Singleton
    fun okHttpClient(): OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    @Provides
    fun clock(): Clock = Clock { System.currentTimeMillis() }

    @Provides
    @Named(DefaultWorkOsAuthApi.WORKOS_BASE_URL)
    fun workOsBaseUrl(config: TeakConfig): String = config.workosBaseUrl

    @Provides
    @Singleton
    fun teakApi(
        config: TeakConfig,
        httpClient: OkHttpClient,
        device: DeviceState,
        sessions: SessionManager,
        @ApplicationScope scope: CoroutineScope,
    ): TeakApi = HttpTeakApi(
        baseUrl = config.appApiUrl,
        httpClient = httpClient,
        device = device,
        token = { forceRefresh -> sessions.accessToken(forceRefresh) },
        signedIn = { sessions.currentSession != null },
        sessionChanges = sessions.state.map { (it as? SessionState.SignedIn)?.user?.id },
        scope = scope,
    )
}

@Module
@InstallIn(SingletonComponent::class)
abstract class DataBindsModule {
    @Binds abstract fun sessionStore(impl: KeystoreSessionStore): SessionStore
    @Binds abstract fun deviceState(impl: AndroidDeviceState): DeviceState
    @Binds abstract fun workOsAuthApi(impl: DefaultWorkOsAuthApi): WorkOsAuthApi
    @Binds abstract fun userBootstrap(impl: DefaultUserBootstrap): UserBootstrap
    @Binds abstract fun cardsRepository(impl: DefaultCardsRepository): CardsRepository
    @Binds abstract fun foldersRepository(impl: DefaultFoldersRepository): FoldersRepository
    @Binds abstract fun tagsRepository(impl: DefaultTagsRepository): TagsRepository
    @Binds abstract fun accountRepository(impl: DefaultAccountRepository): AccountRepository
    @Binds abstract fun languageRepository(impl: DefaultLanguageRepository): LanguageRepository
    @Binds abstract fun preferencesRepository(impl: DataStorePreferencesRepository): PreferencesRepository
    @Binds abstract fun uploadRepository(impl: WorkManagerUploadRepository): UploadRepository
    @Binds abstract fun outbox(impl: FileOutbox): Outbox
    @Binds abstract fun offlineCopies(impl: DiskOfflineCopies): OfflineCopies
}
