package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.api.TeakApi
import com.praveenjuge.teak.core.data.api.V1
import com.praveenjuge.teak.core.data.api.notFoundAsNull
import com.praveenjuge.teak.core.data.api.send
import com.praveenjuge.teak.core.data.api.subscribe
import com.praveenjuge.teak.core.model.Folder
import com.praveenjuge.teak.core.model.FolderKind
import com.praveenjuge.teak.core.model.TagOperation
import com.praveenjuge.teak.core.model.TagOperationKind
import com.praveenjuge.teak.core.model.TagSummary
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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
class DefaultFoldersRepository @Inject constructor(private val api: TeakApi) : FoldersRepository {
    override val folders: Flow<Result<List<Folder>>> = api.subscribe(V1.listFolders())

    override fun folder(id: String): Flow<Result<Folder?>> = api.subscribe(V1.getFolder(id)).notFoundAsNull()

    override suspend fun create(name: String, query: String?): Folder =
        api.send(
            V1.createFolder(
                buildJsonObject {
                    put("name", name.trim())
                    if (query != null) {
                        put("kind", FolderKind.Smart.name.lowercase())
                        put("query", query.trim())
                    } else {
                        put("kind", FolderKind.Manual.name.lowercase())
                    }
                },
            ),
        )

    override suspend fun update(id: String, name: String, query: String?): Folder =
        api.send(
            V1.updateFolder(
                id,
                buildJsonObject {
                    put("name", name.trim())
                    if (query != null) put("query", query.trim())
                },
            ),
        )

    override suspend fun delete(id: String) = api.send(V1.deleteFolder(id))

    override suspend fun restore(id: String): Folder = api.send(V1.restoreFolder(id))

    override suspend fun setCardFolders(cardId: String, folderIds: List<String>) = api.send(V1.setCardFolders(cardId, folderIds))
}

@Singleton
class DefaultTagsRepository @Inject constructor(private val api: TeakApi) : TagsRepository {
    override val summary: Flow<Result<TagSummary?>> = api.subscribe(V1.getTagSummary())

    override suspend fun requestSummary() = api.send(V1.requestTagSummary())

    override suspend fun start(kind: TagOperationKind, from: String, to: String?): TagOperation =
        api.send(V1.startTagOperation(kind, from, to?.trim()))

    override fun operation(id: String): Flow<Result<TagOperation?>> = api.subscribe(V1.getTagOperation(id)).notFoundAsNull()
}
