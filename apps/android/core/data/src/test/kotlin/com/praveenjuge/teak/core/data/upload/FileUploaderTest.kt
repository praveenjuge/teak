package com.praveenjuge.teak.core.data.upload

import com.praveenjuge.teak.core.data.V1Answers
import com.praveenjuge.teak.core.data.FakeTeakApi
import com.praveenjuge.teak.core.data.json
import com.praveenjuge.teak.core.data.api.HttpTeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class FileUploaderTest {
    @get:Rule val folder = TemporaryFolder()
    private val server = MockWebServer().apply { start() }
    private val api = FakeTeakApi()
    private val uploader = FileUploader(api, OkHttpClient())

    @After fun tearDown() = server.shutdown()

    private fun staged(bytes: ByteArray = "hello".toByteArray()): StagedFile {
        val file = folder.newFile("photo.jpg").apply { writeBytes(bytes) }
        return StagedFile(file.path, "photo.jpg", "image/jpeg", file.length(), mapOf("width" to 640.0))
    }

    private fun prepareSucceeds() {
        api.responses["createUpload"] = {
            V1Answers.upload("users/u1/photo.jpg", server.url("/__upload/v1/key").toString())
        }
        api.responses["createCard"] = {
            V1Answers.created("card_1")
        }
    }

    @Test
    fun `returns the card Teak made as the file landed`() = runTest {
        prepareSucceeds()
        server.enqueue(MockResponse().setBody("""{"ok":true,"data":{"key":"users/u1/photo.jpg","cardId":"card_9"}}"""))

        assertEquals("card_9", uploader.upload(staged().copy(saveId = "work-1")))

        val prepare = api.calls.single()
        assertEquals("createUpload", prepare.operation)
        assertEquals("work-1", prepare.json["card"]?.jsonObject?.get("saveId")?.jsonPrimitive?.content)
    }

    @Test
    fun `returns the card an earlier try made, without uploading again`() = runTest {
        api.responses["createUpload"] = {
            V1Answers.upload("users/u1/photo.jpg", server.url("/__upload/v1/key").toString(), cardId = "card_9")
        }
        assertEquals("card_9", uploader.upload(staged()))
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `asks where to upload, PUTs the bytes, then makes the card with the stored file's ETag`() = runTest {
        prepareSucceeds()
        server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"abc123\""))

        assertEquals("card_1", uploader.upload(staged()))

        val put = server.takeRequest()
        assertEquals("PUT", put.method)
        assertEquals("image/jpeg", put.getHeader("Content-Type"))
        assertEquals("hello", put.body.readUtf8())
        val prepare = api.calls.first { it.operation == "createUpload" }
        assertEquals("""{"fileName":"photo.jpg","fileSize":5.0,"mimeType":"image/jpeg","card":{}}""", prepare.body.toString())
        assertEquals("android", prepare.client)
        val create = api.calls.first { it.operation == "createCard" }.json
        assertEquals("users/u1/photo.jpg", create["fileKey"]?.jsonPrimitive?.content)
        assertEquals("\"abc123\"", create["fileEtag"]?.jsonPrimitive?.content)
        assertEquals("android", create["source"]?.jsonPrimitive?.content)
    }

    @Test
    fun `retries a server error, then succeeds`() = runTest {
        prepareSucceeds()
        server.enqueue(MockResponse().setResponseCode(503))
        server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"e\""))
        assertEquals("card_1", uploader.upload(staged()))
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `does not retry a rejected upload`() = runTest {
        prepareSucceeds()
        server.enqueue(MockResponse().setResponseCode(403))
        assertFailsWith<TeakException> { uploader.upload(staged()) }
        assertEquals(1, server.requestCount)
        assertEquals(null, api.calls.firstOrNull { it.operation == "createCard" })
    }

    @Test
    fun `passes on the server's card limit error`() = runTest {
        api.responses["createUpload"] = {
            throw HttpTeakApi.failure(403, """{"code":"CARD_LIMIT_REACHED","error":"You've reached the 200 card limit."}""")
        }
        val error = assertFailsWith<TeakException> { uploader.upload(staged()) }
        assertEquals(TeakException.CARD_LIMIT_REACHED, error.code)
        assertEquals("You've reached the 200 card limit.", error.message)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `refuses files over 100 MB before calling the server`() = runTest {
        val file = staged().copy(size = 100L * 1024 * 1024 + 1)
        val error = assertFailsWith<TeakException> { uploader.upload(file) }
        assertEquals(TeakException.FILE_TOO_LARGE, error.code)
        assertEquals(emptyList(), api.calls)
    }

}
