package com.praveenjuge.teak.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.Button
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.praveenjuge.teak.core.designsystem.component.EmptyState
import com.praveenjuge.teak.core.i18n.tr

private const val PLAY_PACKAGE = "com.praveenjuge.teak"

/** Shown instead of everything else when this version is older than the oldest one the backend serves. */
@Composable
fun UpdateRequiredScreen() {
    val context = LocalContext.current
    Scaffold { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
            EmptyState(
                title = tr("native.app.updateRequired.title"),
                message = tr("native.app.updateRequired.message"),
                icon = Icons.Filled.SystemUpdate,
                action = {
                    Button(onClick = { openPlayListing(context) }) {
                        Text(tr("native.app.updateRequired.action"))
                    }
                },
            )
        }
    }
}

/** Teak's Play listing in the Play Store app, or on the web without it. */
private fun openPlayListing(context: Context) {
    val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$PLAY_PACKAGE"))
    try {
        context.startActivity(market)
    } catch (_: ActivityNotFoundException) {
        val web = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$PLAY_PACKAGE"))
        runCatching { context.startActivity(web) }
    }
}
