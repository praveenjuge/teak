package com.praveenjuge.teak.core.data.repository

import com.praveenjuge.teak.core.data.V1Answers
import android.app.LocaleManager
import android.content.Context
import android.os.LocaleList
import androidx.test.core.app.ApplicationProvider
import com.praveenjuge.teak.core.data.FakeTeakApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.data.auth.SessionState
import com.praveenjuge.teak.core.data.auth.SessionUser
import com.praveenjuge.teak.core.i18n.AppLanguage
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertNull

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DefaultLanguageRepositoryTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val api = FakeTeakApi()
    private val signedIn = flowOf(SessionState.SignedIn(SessionUser("w1", "a@b.c", emailVerified = true, name = "A")))

    @Test
    fun `a system language that can't be saved yet stays pending and wins over the account`() = runTest {
        AppLanguage.apply(context, "en")
        api.responses["getMe"] = { V1Answers.me("u1", "a@b.c", "en") }
        context.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fr")
        api.responses["updateMe"] = { throw TeakException(null, "offline") }

        val repository = DefaultLanguageRepository(context, api)
        repository.follow(signedIn)
        assertEquals("fr", repository.current.value)
        assertEquals("fr", AppLanguage.systemChoice(context))

        api.responses["updateMe"] = { buildJsonObject { put("data", buildJsonObject { put("locale", JsonPrimitive("fr")) }) } }
        repository.follow(signedIn)
        assertEquals("fr", repository.current.value)
        assertNull(AppLanguage.systemChoice(context))
        assertEquals(
            """{"locale":"fr"}""",
            api.calls.last { it.operation == "updateMe" }.body.toString(),
        )
    }

    @Test
    fun `nothing is asked of the account until someone is signed in`() = runTest {
        AppLanguage.apply(context, "en")
        api.responses["getMe"] = { V1Answers.me("u1", "a@b.c", "fr") }
        val repository = DefaultLanguageRepository(context, api)

        repository.follow(flowOf(SessionState.Loading, SessionState.SignedOut))
        assertEquals(emptyList(), api.calls.toList())

        repository.follow(signedIn)
        assertEquals("fr", repository.current.value)
    }
}
