package com.praveenjuge.teak.core.data.repository

import android.content.Context
import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.send
import com.praveenjuge.teak.core.data.api.subscribe
import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.data.catchingFailures
import com.praveenjuge.teak.core.i18n.AppLanguage
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import javax.inject.Inject
import javax.inject.Singleton

interface LanguageRepository {
    val current: StateFlow<String>

    suspend fun choose(code: String)

    suspend fun follow(session: Flow<SessionState>)
}

@Singleton
class DefaultLanguageRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: TeakApi,
) : LanguageRepository {
    private val _current = MutableStateFlow(AppLanguage.current(context))
    override val current: StateFlow<String> = _current.asStateFlow()

    private var lastSeen: String? = null

    override suspend fun choose(code: String) {
        val previous = _current.value
        if (code == previous) return
        apply(code)
        try {
            save(code)
        } catch (error: Exception) {
            apply(previous)
            throw error
        }
    }

    override suspend fun follow(session: Flow<SessionState>) {
        AppLanguage.systemChoice(context)?.let { _current.value = it }
        // Asking before the stored session is read, or signed out, would only be refused.
        session.map { (it as? SessionState.SignedIn)?.user?.id }.distinctUntilChanged().collectLatest { userId ->
            if (userId != null) followAccount()
        }
    }

    private suspend fun followAccount() {
        api.subscribe(V1.getMe()).collect { result ->
            val code = result.getOrNull()?.locale?.takeIf { it in AppLanguage.codes } ?: return@collect
            AppLanguage.systemChoice(context)?.let { picked ->
                if (code == picked || catchingFailures { save(picked) }.isSuccess) {
                    AppLanguage.systemChoiceSaved(context)
                    lastSeen = picked
                }
                return@collect
            }
            if (code == lastSeen) return@collect
            lastSeen = code
            if (code != _current.value) apply(code)
        }
    }

    private suspend fun save(code: String) {
        api.send(V1.updateMe(code))
        lastSeen = code
    }

    private fun apply(code: String) {
        AppLanguage.apply(context, code)
        _current.value = code
    }
}
