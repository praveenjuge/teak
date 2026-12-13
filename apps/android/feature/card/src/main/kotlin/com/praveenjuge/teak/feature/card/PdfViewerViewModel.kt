package com.praveenjuge.teak.feature.card

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import androidx.core.graphics.createBitmap
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.praveenjuge.teak.core.data.catchingFailures
import com.praveenjuge.teak.core.data.repository.CardsRepository
import com.praveenjuge.teak.core.model.CardSheet
import com.praveenjuge.teak.core.model.UiText
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.Closeable
import java.io.File
import java.io.IOException

data class PdfPageSize(val width: Int, val height: Int) {
    val ratio: Float get() = width.coerceAtLeast(1).toFloat() / height.coerceAtLeast(1)
}

sealed interface PdfLoad {
    data object Loading : PdfLoad
    data object Failed : PdfLoad
    data class Ready(val pages: List<PdfPageSize>) : PdfLoad
}

data class PdfViewerUiState(
    val title: UiText? = null,
    val fileUrl: String? = null,
    val file: File? = null,
    val load: PdfLoad = PdfLoad.Loading,
)

@HiltViewModel(assistedFactory = PdfViewerViewModel.Factory::class)
class PdfViewerViewModel @AssistedInject constructor(
    @Assisted private val cardId: String,
    private val repository: CardsRepository,
    private val files: CardFiles,
) : ViewModel() {
    private val _uiState = MutableStateFlow(PdfViewerUiState())
    val uiState: StateFlow<PdfViewerUiState> = _uiState.asStateFlow()

    private var document: OpenPdf? = null

    init {
        load()
    }

    fun retry() {
        if (_uiState.value.load == PdfLoad.Failed) load()
    }

    suspend fun render(index: Int, widthPx: Int): Bitmap? = withContext(Dispatchers.IO) {
        runCatching { document?.render(index, widthPx) }.getOrNull()
    }

    fun contentUri(file: File): Uri = files.contentUri(file)

    private fun load() {
        _uiState.update { it.copy(load = PdfLoad.Loading) }
        viewModelScope.launch {
            catchingFailures {
                val card = repository.card(cardId).first().getOrThrow() ?: throw IOException("The card is gone")
                val url = safeExternalUrl(card.fileUrl) ?: throw IOException("The card has no file")
                _uiState.update { it.copy(title = CardSheet.title(card), fileUrl = url) }
                val file = repository.offlineFile(card.id) ?: files.cachedDocument(url, card.id, "pdf")
                file to withContext(Dispatchers.IO) { OpenPdf.open(file) }
            }
                .onSuccess { (file, opened) ->
                    document?.close()
                    document = opened
                    _uiState.update { it.copy(file = file, load = PdfLoad.Ready(opened.pages)) }
                }
                .onFailure { _uiState.update { it.copy(load = PdfLoad.Failed) } }
        }
    }

    override fun onCleared() {
        document?.close()
    }

    @AssistedFactory
    interface Factory {
        fun create(cardId: String): PdfViewerViewModel
    }
}

private class OpenPdf(private val descriptor: ParcelFileDescriptor, private val renderer: PdfRenderer) : Closeable {
    val pages: List<PdfPageSize> = (0 until renderer.pageCount).map { index ->
        renderer.openPage(index).use { PdfPageSize(it.width, it.height) }
    }
    private var closed = false

    fun render(index: Int, widthPx: Int): Bitmap? = synchronized(this) {
        if (closed || index !in pages.indices) return null
        val width = widthPx.coerceIn(1, MAX_PAGE_WIDTH_PX)
        val height = (width / pages[index].ratio).toInt().coerceIn(1, MAX_PAGE_WIDTH_PX * 4)
        val bitmap = createBitmap(width, height)
        bitmap.eraseColor(Color.WHITE)
        renderer.openPage(index).use { it.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
        bitmap
    }

    override fun close() {
        synchronized(this) {
            if (closed) return
            closed = true
            renderer.close()
            descriptor.close()
        }
    }

    companion object {
        const val MAX_PAGE_WIDTH_PX = 1600

        fun open(file: File): OpenPdf {
            val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            var renderer: PdfRenderer? = null
            var opened: OpenPdf? = null
            try {
                renderer = PdfRenderer(descriptor)
                opened = OpenPdf(descriptor, renderer)
                return opened
            } finally {
                if (opened == null) {
                    renderer?.close()
                    descriptor.close()
                }
            }
        }
    }
}
