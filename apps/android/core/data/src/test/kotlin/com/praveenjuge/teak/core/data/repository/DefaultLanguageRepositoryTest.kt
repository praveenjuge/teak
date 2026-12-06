package com.praveenjuge.teak.core.data.repository

import android.app.LocaleManager
import android.content.Context
import android.os.LocaleList
import androidx.test.core.app.ApplicationProvider
import com.praveenjuge.teak.core.data.FakeAppApi
import com.praveenjuge.teak.core.data.api.TeakException
import com.praveenjuge.teak.core.i18n.AppLanguage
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
    private val api = FakeAppApi()

    @Test
    fun `a system language that can't be saved yet stays pending and wins over the account`() = runTest {
        AppLanguage.apply(context, "en")
        api.responses["settings/preferences:getPreferences"] = { buildJsonObject { put("locale", "en") } }
        // Settings → Apps → Teak → Language → Français.
        context.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fr")
        api.responses["settings/preferences:setLocale"] = { throw TeakException(null, "offline") }

        val repository = DefaultLanguageRepository(context, api)
        repository.follow()
        assertEquals("fr", repository.current.value)
        assertEquals("fr", AppLanguage.systemChoice(context))

        api.responses["settings/preferences:setLocale"] = { buildJsonObject { put("locale", JsonPrimitive("fr")) } }
        repository.follow()
        assertEquals("fr", repository.current.value)
        assertNull(AppLanguage.systemChoice(context))
        assertEquals(
            mapOf("locale" to "fr"),
            api.calls.last { it.name == "settings/preferences:setLocale" }.args,
        )
    }
}
