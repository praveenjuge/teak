package com.praveenjuge.teak.core.model

object BulkCopy {
    private fun done(action: BulkAction, count: Int, folder: String?): UiText = when (action) {
        BulkAction.Favorite -> UiText.of("native.bulk.done.favorite", count = count)
        BulkAction.Unfavorite -> UiText.of("native.bulk.done.unfavorite", count = count)
        BulkAction.Archive -> UiText.of("native.bulk.done.archive", count = count)
        BulkAction.Unarchive -> UiText.of("native.bulk.done.unarchive", count = count)
        BulkAction.AddTags -> UiText.of("native.bulk.done.addTags", count = count)
        BulkAction.RemoveTags -> UiText.of("native.bulk.done.removeTags", count = count)
        BulkAction.Delete -> UiText.of("native.bulk.done.delete", count = count)
        BulkAction.Restore -> UiText.of("native.bulk.done.restore", count = count)
        BulkAction.AddToFolder -> folder?.let { UiText.of("native.bulk.done.addToFolder", it, count = count) }
            ?: UiText.of("native.bulk.done.addToTheFolder", count = count)
    }

    private fun failed(action: BulkAction): UiText = when (action) {
        BulkAction.Favorite -> UiText.of("native.bulk.failed.favorite")
        BulkAction.Unfavorite -> UiText.of("native.bulk.failed.unfavorite")
        BulkAction.Archive -> UiText.of("native.bulk.failed.archive")
        BulkAction.Unarchive -> UiText.of("native.bulk.failed.unarchive")
        BulkAction.AddTags -> UiText.of("native.bulk.failed.addTags")
        BulkAction.RemoveTags -> UiText.of("native.bulk.failed.removeTags")
        BulkAction.Delete -> UiText.of("native.bulk.failed.delete")
        BulkAction.Restore -> UiText.of("native.bulk.failed.restore")
        BulkAction.AddToFolder -> UiText.of("native.bulk.failed.addToFolder")
    }

    fun partial(done: UiText, failedCount: Int): UiText =
        if (failedCount > 0) UiText.of("native.bulk.partial", done, count = failedCount) else done

    fun result(action: BulkAction, updated: Int, failedCount: Int, folder: String? = null): UiText =
        if (updated == 0) failed(action) else partial(done(action, updated, folder), failedCount)

    fun undoOf(action: BulkAction): BulkAction? = when (action) {
        BulkAction.Archive -> BulkAction.Unarchive
        BulkAction.Unarchive -> BulkAction.Archive
        BulkAction.Delete -> BulkAction.Restore
        else -> null
    }
}
