package com.praveenjuge.teak.feature.capture.share

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.praveenjuge.teak.core.data.UpdateGate
import com.praveenjuge.teak.core.data.prefs.PreferencesRepository
import com.praveenjuge.teak.core.data.prefs.ThemePreference
import com.praveenjuge.teak.core.designsystem.theme.TeakTheme
import com.praveenjuge.teak.core.i18n.AppLanguage
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.launch
import javax.inject.Inject

@AndroidEntryPoint
class ShareActivity : ComponentActivity() {
    private val viewModel: ShareViewModel by viewModels()

    @Inject lateinit var preferences: PreferencesRepository

    @Inject lateinit var updateGate: UpdateGate

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AppLanguage.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ShareIntents.processTextReply(intent)?.let { setResult(RESULT_OK, it) }
        val items = ShareIntents.items(intent)
        whenCurrent { viewModel.start(items) }
        setContent {
            val theme by preferences.theme.collectAsStateWithLifecycle(ThemePreference.System)
            val wallpaperColors by preferences.useWallpaperColors.collectAsStateWithLifecycle(false)
            val dark = when (theme) {
                ThemePreference.System -> isSystemInDarkTheme()
                ThemePreference.Light -> false
                ThemePreference.Dark -> true
            }
            TeakTheme(darkTheme = dark, wallpaperColors = wallpaperColors) {
                val state by viewModel.uiState.collectAsStateWithLifecycle()
                ShareSheet(
                    state = state,
                    closeRequests = viewModel.close,
                    onOpenTeak = ::openTeak,
                    onClosed = ::finish,
                    details = ShareDetailsActions(
                        onAdd = viewModel::addDetails,
                        onTagInput = viewModel::updateTagInput,
                        onAddTag = viewModel::addTag,
                        onRemoveTag = viewModel::removeTag,
                        onNote = viewModel::updateNote,
                        onSave = viewModel::saveDetails,
                    ),
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        ShareIntents.processTextReply(intent)?.let { setResult(RESULT_OK, it) }
        val items = ShareIntents.items(intent)
        whenCurrent { viewModel.startAgain(items) }
    }

    /**
     * Saves only while this version may still sync. Below the server's minimum, Teak opens on its
     * "Update Teak" screen instead, and nothing shared is saved.
     */
    private fun whenCurrent(save: () -> Unit) {
        lifecycleScope.launch {
            updateGate.awaitAuthMode(UPDATE_CHECK_MS)
            if (updateGate.holdsWrites) openTeak() else save()
        }
    }

    private companion object {
        /** The cached minimum loads at once; a first launch waits this long for the live one. */
        const val UPDATE_CHECK_MS = 2_000L
    }

    private fun openTeak() {
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }
}
