package com.praveenjuge.teak.core.data.upload

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.workDataOf
import androidx.work.testing.WorkManagerTestInitHelper
import com.praveenjuge.teak.core.data.FakeConvexApi
import com.praveenjuge.teak.core.data.UpdateGate
import com.praveenjuge.teak.core.data.convex.TeakException
import com.praveenjuge.teak.core.model.AuthMode
import com.praveenjuge.teak.core.model.UiText
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class UploadQueueTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val server = MockWebServer().apply { start() }
    private val convex = FakeConvexApi()
    private val uploader = FileUploader(convex, OkHttpClient())
    private val authMode = MutableStateFlow<AuthMode?>(null)
    private val factory = object : WorkerFactory() {
        override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters): ListenableWorker =
            UploadWorker(appContext, workerParameters, uploader, UpdateGate(authMode, "1.0.97"), convex)
    }

    /** What `auth:getAuthMode` answers right now. */
    private fun serverMinimum(android: String) {
        convex.responses["auth:getAuthMode"] = {
            buildJsonObject {
                put("primary", "workos")
                put("signupsDisabled", false)
                putJsonObject("minimumAppVersions") { put("android", android) }
            }
        }
    }

    @Before
    fun setUp() {
        serverMinimum("1.0.0")
        convex.responses["cards:uploadAndCreateCard"] = {
            buildJsonObject {
                put("success", true)
                put("uploadKey", "users/u1/${it["fileName"]}")
                put("uploadUrl", server.url("/upload").toString())
            }
        }
        convex.responses["cards:finalizeUploadedCard"] = {
            buildJsonObject {
                put("success", true)
                put("cardId", "card_${it["fileName"]}")
            }
        }
        WorkManagerTestInitHelper.initializeTestWorkManager(
            context,
            Configuration.Builder().setExecutor(SynchronousExecutor()).setWorkerFactory(factory).build(),
        )
    }

    @After
    fun tearDown() = server.shutdown()

    private fun staged(name: String, mime: String): StagedFile {
        val file = File(StagingArea.newSlot(context), name).apply { writeText("bytes of $name") }
        return StagedFile(file.path, name, mime, file.length())
    }

    /** A retry count for [file]'s slot, as a network failure leaves it. */
    private fun failureCount(file: StagedFile): File =
        StagingArea.failuresOf(File(file.path).parentFile!!).apply { parentFile!!.mkdirs(); writeText("1") }

    private fun runQueue() {
        val driver = requireNotNull(WorkManagerTestInitHelper.getTestDriver(context))
        val deadline = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < deadline) {
            val infos = WorkManager.getInstance(context).getWorkInfosByTag(UploadWorker.TAG).get()
            if (infos.all { it.state.isFinished }) break
            infos.filter { it.state == WorkInfo.State.ENQUEUED }.forEach { driver.setAllConstraintsMet(it.id) }
            Thread.sleep(50)
        }
    }

    private fun minimum(android: String) =
        AuthMode(primary = "workos", signupsDisabled = false, minimumAppVersions = AuthMode.MinimumAppVersions(android = android))

    @Test
    fun `below the server's minimum version a queued file waits, still staged`() {
        authMode.value = minimum("1.0.0")
        serverMinimum("1.0.98")
        val file = staged("photo.jpg", "image/jpeg")
        WorkManagerUploadRepository(context).enqueue(listOf(file))
        val driver = requireNotNull(WorkManagerTestInitHelper.getTestDriver(context))
        val workManager = WorkManager.getInstance(context)
        driver.setAllConstraintsMet(workManager.getWorkInfosByTag(UploadWorker.TAG).get().single().id)
        val deadline = System.currentTimeMillis() + 5_000
        while (workManager.getWorkInfosByTag(UploadWorker.TAG).get().single().runAttemptCount < 1 &&
            System.currentTimeMillis() < deadline
        ) {
            Thread.sleep(50)
        }

        val info = workManager.getWorkInfosByTag(UploadWorker.TAG).get().single()
        assertEquals(1, info.runAttemptCount)
        assertEquals(WorkInfo.State.ENQUEUED, info.state)
        assertTrue(File(file.path).exists(), "the staged copy is kept for the updated app")
        assertTrue(convex.calls.all { it.name == "auth:getAuthMode" }, "only the minimum was asked for")
    }

    @Test
    fun `runs held for an update don't use up a file's network retries`() {
        convex.responses["cards:uploadAndCreateCard"] = {
            throw TeakException(TeakException.OFFLINE, "Check your connection and try again.")
        }
        val file = staged("photo.jpg", "image/jpeg")
        val input = workDataOf(
            UploadWorker.KEY_PATH to file.path,
            UploadWorker.KEY_NAME to file.fileName,
            UploadWorker.KEY_MIME to file.mimeType,
            UploadWorker.KEY_SIZE to file.size,
        )
        // As if held for five runs, then run by the updated app while offline.
        val worker = TestListenableWorkerBuilder<UploadWorker>(context, input)
            .setRunAttemptCount(5)
            .setWorkerFactory(factory)
            .build()

        repeat(3) { assertEquals(ListenableWorker.Result.retry(), runBlocking { worker.doWork() }) }
        assertTrue(File(file.path).exists(), "three network failures keep the staged copy")
        assertTrue(runBlocking { worker.doWork() } is ListenableWorker.Result.Success)
        assertFalse(File(file.path).exists(), "the fourth gives up and deletes it")
    }

    @Test
    fun `a staged file's own name never collides with its retry count`() {
        convex.responses["cards:uploadAndCreateCard"] = {
            throw TeakException(TeakException.OFFLINE, "Check your connection and try again.")
        }
        val file = staged(".offline-failures", "text/plain")
        val worker = TestListenableWorkerBuilder<UploadWorker>(
            context,
            workDataOf(
                UploadWorker.KEY_PATH to file.path,
                UploadWorker.KEY_NAME to file.fileName,
                UploadWorker.KEY_MIME to file.mimeType,
                UploadWorker.KEY_SIZE to file.size,
            ),
        ).setWorkerFactory(factory).build()

        assertEquals(ListenableWorker.Result.retry(), runBlocking { worker.doWork() })
        assertEquals("bytes of .offline-failures", File(file.path).readText())
    }

    @Test
    fun `at the server's minimum version a queued file uploads`() {
        authMode.value = minimum("1.0.97")
        serverMinimum("1.0.97")
        server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"e\""))
        WorkManagerUploadRepository(context).enqueue(listOf(staged("photo.jpg", "image/jpeg")))
        runQueue()

        assertEquals(1, convex.calls.count { it.name == "cards:finalizeUploadedCard" })
    }

    @Test
    fun `each queued file uploads under its own name and type`() {
        repeat(3) { server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"e$it\"")) }
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(
            listOf(
                staged("recording.m4a", "audio/mp4"),
                staged("photo.jpg", "image/jpeg"),
                staged("clip.mp4", "video/mp4"),
            ),
        )
        runQueue()

        val prepared = convex.calls.filter { it.name == "cards:uploadAndCreateCard" }.map { it.args["fileName"] to it.args["fileType"] }
        assertEquals(
            listOf("recording.m4a" to "audio/mp4", "photo.jpg" to "image/jpeg", "clip.mp4" to "video/mp4"),
            prepared,
        )
        val names = WorkManager.getInstance(context).getWorkInfosByTag(UploadWorker.TAG).get()
            .map { info -> info.tags.first { it.startsWith(UploadWorker.NAME_TAG_PREFIX) }.removePrefix(UploadWorker.NAME_TAG_PREFIX) }
            .toSet()
        assertEquals(setOf("recording.m4a", "photo.jpg", "clip.mp4"), names)
    }

    @Test
    fun `a failed upload shows its own error and the next file still uploads`() {
        server.enqueue(MockResponse().setResponseCode(200))
        val prepare = convex.responses.getValue("cards:uploadAndCreateCard")
        convex.responses["cards:uploadAndCreateCard"] = { args ->
            if (args["fileName"] != "recording.m4a") {
                prepare(args)
            } else {
                buildJsonObject {
                    put("success", false)
                    put("errorCode", TeakException.UNSUPPORTED_TYPE)
                    put("error", "This file type isn't supported.")
                }
            }
        }
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(listOf(staged("recording.m4a", "audio/mp4"), staged("photo.jpg", "image/jpeg")))
        runQueue()

        val rows = runBlocking { withTimeout(5_000) { repository.uploads.first { it.size == 2 } } }.associateBy { it.fileName }
        val failed = rows.getValue("recording.m4a")
        assertEquals(UploadStatus.State.Failed, failed.state)
        assertEquals(UiText.of("errors.cards.UNSUPPORTED_TYPE"), failed.errorText)
        assertEquals(TeakException.UNSUPPORTED_TYPE, failed.errorCode)
        val saved = rows.getValue("photo.jpg")
        assertEquals(UploadStatus.State.Saved, saved.state)
        assertNull(saved.errorText)
    }

    @Test
    fun `a failure on this device keeps its catalog words for the row`() {
        server.enqueue(MockResponse().setResponseCode(403))
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(listOf(staged("photo.jpg", "image/jpeg")))
        runQueue()

        val row = runBlocking { withTimeout(5_000) { repository.uploads.first { it.isNotEmpty() } } }.single()
        assertEquals(UploadStatus.State.Failed, row.state)
        assertEquals(UiText.of("native.errors.uploadStatus", "403"), row.errorText)
    }

    @Test
    fun `a full card limit stops the queue, explains every row and deletes every staged copy`() {
        convex.responses["cards:uploadAndCreateCard"] = {
            buildJsonObject {
                put("success", false)
                put("errorCode", TeakException.CARD_LIMIT_REACHED)
                put("error", "You've reached the Free plan's card limit.")
            }
        }
        val files = listOf(
            staged("recording.m4a", "audio/mp4"),
            staged("photo.jpg", "image/jpeg"),
            staged("clip.mp4", "video/mp4"),
        )
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(files)
        runQueue()

        assertEquals(1, convex.calls.count { it.name == "cards:uploadAndCreateCard" })
        files.forEach { assertFalse(File(it.path).parentFile!!.exists(), "${it.fileName} is still staged") }
        val rows = runBlocking { withTimeout(5_000) { repository.uploads.first { it.size == 3 } } }.associateBy { it.fileName }
        rows.values.forEach {
            assertEquals(UploadStatus.State.Failed, it.state)
            assertEquals(TeakException.CARD_LIMIT_REACHED, it.errorCode)
        }
        assertEquals(UiText.of("errors.cards.CARD_LIMIT_REACHED"), rows.getValue("recording.m4a").errorText)
        assertEquals(UiText.of("native.errors.skippedAtLimit"), rows.getValue("photo.jpg").errorText)
        assertEquals(UiText.of("native.errors.skippedAtLimit"), rows.getValue("clip.mp4").errorText)
    }

    @Test
    fun `an unexpected error fails only its own upload and deletes its copy`() {
        server.enqueue(MockResponse().setResponseCode(200))
        val prepare = convex.responses.getValue("cards:uploadAndCreateCard")
        convex.responses["cards:uploadAndCreateCard"] = { args ->
            if (args["fileName"] == "recording.m4a") error("Unexpected") else prepare(args)
        }
        val files = listOf(staged("recording.m4a", "audio/mp4"), staged("photo.jpg", "image/jpeg"))
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(files)
        runQueue()

        val rows = runBlocking { withTimeout(5_000) { repository.uploads.first { it.size == 2 } } }.associateBy { it.fileName }
        val failed = rows.getValue("recording.m4a")
        assertEquals(UploadStatus.State.Failed, failed.state)
        assertEquals(UiText.of("native.errors.generic"), failed.errorText)
        assertEquals(UploadStatus.State.Saved, rows.getValue("photo.jpg").state)
        assertFalse(File(files[0].path).parentFile!!.exists(), "the failed copy is still staged")
    }

    @Test
    fun `discarding cancels queued uploads and deletes their copies`() {
        val files = listOf(staged("recording.m4a", "audio/mp4"), staged("photo.jpg", "image/jpeg"))
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(files)
        val counter = failureCount(files[0])

        runBlocking { repository.discardAll() }

        assertTrue(WorkManager.getInstance(context).getWorkInfosByTag(UploadWorker.TAG).get().isEmpty())
        assertFalse(StagingArea.root(context).exists())
        assertFalse(counter.exists(), "its retry count goes too")
        assertTrue(convex.calls.isEmpty())
    }

    @Test
    fun `the sweep deletes old copies no upload owns`() {
        val dayAgo = System.currentTimeMillis() - 25 * 60 * 60 * 1000L
        val queued = staged("photo.jpg", "image/jpeg")
        val repository = WorkManagerUploadRepository(context)
        repository.enqueue(listOf(queued))
        val queuedSlot = File(queued.path).parentFile!!.apply { setLastModified(dayAgo) }
        val abandoned = StagingArea.newSlot(context).apply { File(this, "memo.m4a").writeText("half a memo"); setLastModified(dayAgo) }
        val recording = StagingArea.newSlot(context).apply { File(this, "memo.m4a").writeText("still recording") }
        val queuedCounter = failureCount(queued)
        val orphanCounter = StagingArea.failuresOf(abandoned).apply { parentFile!!.mkdirs(); writeText("2") }

        runBlocking { repository.sweepAbandoned() }

        assertFalse(abandoned.exists())
        assertTrue(queuedSlot.exists())
        assertTrue(recording.exists())
        assertFalse(orphanCounter.exists(), "a retry count without its copy goes")
        assertTrue(queuedCounter.exists(), "a queued upload keeps its retry count")
    }

    @Test
    fun `a file URI is never read`() {
        val secret = File(context.filesDir, "secret.txt").apply { writeText("private") }
        val result = runBlocking { WorkManagerUploadRepository(context).stage(listOf(Uri.fromFile(secret))) }

        assertTrue(result.files.isEmpty())
        assertEquals(listOf(SkippedFile.unreadable("secret.txt")), result.skipped)
    }
}
