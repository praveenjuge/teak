package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import org.junit.Test
import kotlin.test.assertEquals

/** Runs the rows in `tags.json`, which `packages/shared` and the web's tag tests and Apple's `HiddenTags` run too. */
class TagsTest {
    @Serializable
    private data class Hidden(val tags: List<String>, val hidden: Boolean)

    @Serializable
    private data class Hint(val before: List<String>, val added: String, val hides: Boolean)

    @Serializable
    private data class Name(val name: String, val error: String?)

    @Serializable
    private data class Rows(val hidden: List<Hidden>, val hint: List<Hint>, val names: List<Name>)

    private val rows = Fixtures.load<Rows>("tags")

    @Test
    fun `hides cards tagged secret or hidden`() {
        for (row in rows.hidden) assertEquals(row.hidden, Tags.isHiddenList(row.tags), "${row.tags}")
    }

    @Test
    fun `says when a tag hides a card that was showing`() {
        for (row in rows.hint) {
            assertEquals(row.hides, Tags.hiddenHintText(row.before, row.added) != null, "${row.before} + ${row.added}")
        }
    }

    @Test
    fun `refuses the tag names the backend refuses`() {
        for (row in rows.names) {
            val key = (Tags.invalidNameText(row.name) as UiText.Message?)?.key
            assertEquals(row.error?.let { "errors.tags.$it" }, key, row.name)
        }
    }
}
