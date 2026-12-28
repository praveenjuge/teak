package com.praveenjuge.teak.feature.card

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performSemanticsAction
import com.praveenjuge.teak.core.model.Card
import com.praveenjuge.teak.core.model.CardType
import com.praveenjuge.teak.core.model.FileMetadata
import com.praveenjuge.teak.core.model.PreparedText
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertNull

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class PreparedTextViewTest {
    @get:Rule val compose = createComposeRule()

    private val markdown = """
        {"kind":"markdown","heading":"Trip","nodes":[
          {"tag":"h1","children":["Trip"]},"\n",
          {"tag":"p","children":["Pack ",{"tag":"strong","children":["bags"]}]},"\n",
          {"tag":"ul","children":["\n",{"tag":"li","task":true,"children":[{"tag":"check","checked":true}," Milk"]},"\n"]},"\n",
          {"tag":"table","children":[{"tag":"thead","children":[{"tag":"tr","children":[
            {"tag":"th","align":null,"children":["Plan"]},{"tag":"th","align":"right","children":["Price"]}]}]},
            {"tag":"tbody","children":[{"tag":"tr","children":[
            {"tag":"td","align":null,"children":["Free"]},{"tag":"td","align":"right","children":["$0"]}]}]}]},"\n",
          {"tag":"pre","language":"ts","code":"let a\n","colors":[3,2,3,0]}
        ]}
    """.trimIndent()

    @Test
    fun `draws a Markdown file the server prepared`() {
        compose.setContent { PreparedTextView(PreparedText.parse(markdown)) }

        compose.onNode(isHeading() and hasText("Trip")).assertIsDisplayed()
        compose.onNodeWithText("Pack bags").assertIsDisplayed()
        compose.onNodeWithText("Milk").assertIsDisplayed()
        compose.onAllNodes(hasStateDescription("Checked")).assertCountEquals(1)
        for (cell in listOf("Plan", "Price", "Free", "$0")) compose.onNodeWithText(cell).assertIsDisplayed()
        compose.onNodeWithText("let a").assertIsDisplayed()
        compose.onAllNodesWithText("**", substring = true).assertCountEquals(0)
    }

    @Test
    fun `draws only the rows on screen of a long code file, and scrolls to its end`() {
        val code = (1..3000).joinToString("\n") { "row $it;" }
        compose.setContent { PreparedTextView(PreparedText.Code(code, null)) }

        compose.onNodeWithText("row 1;", substring = true).assertIsDisplayed()
        compose.onAllNodesWithText("row 3000;", substring = true).assertCountEquals(0)

        compose.onNode(hasScrollToIndexAction()).performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 1_000_000f) }
        compose.onNodeWithText("row 3000;", substring = true).assertIsDisplayed()
        compose.onAllNodesWithText("row 1;", substring = true).assertCountEquals(0)
    }

    @Test
    fun `colors code by the server's runs`() {
        val styled = coloredCode("let a", listOf(3, 2, 3, 0))

        assertEquals("let a", styled.text)
        assertEquals(listOf(Triple(0, 3, Color(0xFF569CD6))), styled.spanStyles.map { Triple(it.start, it.end, it.item.color) })
        assertEquals(emptyList(), coloredCode("let a", null).spanStyles)
    }

    @Test
    fun `asks the server for the view that fits the file`() = runTest {
        val asked = mutableListOf<String>()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            asked += chain.request().url.toString()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("""{"kind":"code","code":"a","colors":null}""".toResponseBody()).build()
        }.build()
        val files = CardFiles(RuntimeEnvironment.getApplication(), client)

        val text = files.fetchPrepared("https://files.example.com/a.tsx?sig=1", "code-tsx")

        assertEquals(PreparedText.Code("a", null), text)
        assertEquals(listOf("https://files.example.com/__prepared/v1/code-tsx/a.tsx?sig=1"), asked)
        assertEquals("code-tsx", preparedView(file("a.tsx", "tsx")))
        assertEquals("code-plain", preparedView(file("a.yaml", null)))
        assertEquals("markdown", preparedView(file("a.mdx", "mdx")))
        assertNull(preparedView(file("a.pdf", null)))
    }

    private fun file(name: String, language: String?) = Card(
        id = "c1",
        creationTime = 0.0,
        type = CardType.Document,
        content = "",
        fileMetadata = FileMetadata(fileName = name, language = language),
    )
}
