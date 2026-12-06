package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.api.AppApi
import com.praveenjuge.teak.core.data.api.AppFunctions
import com.praveenjuge.teak.core.data.api.mutation
import com.praveenjuge.teak.core.data.api.subscribe
import com.praveenjuge.teak.core.model.Folder
import com.praveenjuge.teak.core.model.FolderKind
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagOperationKind
import com.praveenjuge.teak.core.model.TagSummary
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton

interface FoldersRepository {
    val folders: Flow<Result<List<Folder>>>

    fun folder(id: String): Flow<Result<Folder?>>

    /** A manual folder, or a smart one when [query] is set: a saved search. */
    suspend fun create(name: String, query: String? = null): Folder
    suspend fun update(id: String, name: String, query: String? = null): Folder

    /** Deletes the folder; its cards stay in the library. [restore] brings it back for a short while. */
    suspend fun delete(id: String)
    suspend fun restore(id: String): Folder

    suspend fun setCardFolders(cardId: String, folderIds: List<String>)
}

interface TagsRepository {
    /** Every tag with its card count; null until the summary is first computed. */
    val summary: Flow<Result<TagSummary?>>

    suspend fun requestSummary()

    suspend fun start(kind: TagOperationKind, from: String, to: String? = null): TagOperation

    fun operation(id: String): Flow<Result<TagOperation?>>
}

@Singleton
class DefaultFoldersRepository @Inject constructor(private val api: AppApi) : FoldersRepository {
    override val folders: Flow<Result<List<Folder>>> = api.subscribe(AppFunctions.listFolders)

    override fun folder(id: String): Flow<Result<Folder?>> = api.subscribe(AppFunctions.getFolder, mapOf("folderId" to id))

    override suspend fun create(name: String, query: String?): Folder =
        api.mutation(
            AppFunctions.createFolder,
            buildMap {
                put("name", name.trim())
                if (query != null) {
                    put("kind", "smart")
                    put("query", query.trim())
                } else {
                    put("kind", FolderKind.Manual.name.lowercase())
                }
            },
        )

    override suspend fun update(id: String, name: String, query: String?): Folder =
        api.mutation(
            AppFunctions.updateFolder,
            buildMap {
                put("folderId", id)
                put("name", name.trim())
                if (query != null) put("query", query.trim())
            },
        )

    override suspend fun delete(id: String) {
        api.mutation(AppFunctions.deleteFolder, mapOf("folderId" to id))
    }

    override suspend fun restore(id: String): Folder = api.mutation(AppFunctions.restoreFolder, mapOf("folderId" to id))

    override suspend fun setCardFolders(cardId: String, folderIds: List<String>) {
        api.mutation(AppFunctions.setCardFolders, mapOf("cardId" to cardId, "folderIds" to folderIds))
    }
}

@Singleton
class DefaultTagsRepository @Inject constructor(private val api: AppApi) : TagsRepository {
    override val summary: Flow<Result<TagSummary?>> = api.subscribe(AppFunctions.listTagSummary)

    override suspend fun requestSummary() {
        api.mutation(AppFunctions.requestTagSummary)
    }

    override suspend fun start(kind: TagOperationKind, from: String, to: String?): TagOperation =
        api.mutation(
            AppFunctions.startTagOperation,
            buildMap {
                put("kind", kind.wireName)
                put("from", from)
                if (to != null) put("to", to.trim())
            },
        )

    override fun operation(id: String): Flow<Result<TagOperation?>> =
        api.subscribe(AppFunctions.getTagOperation, mapOf("operationId" to id))
}
