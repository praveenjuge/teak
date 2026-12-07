package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Rows from `taskLists.json`, which TeakCore's TaskListTests and the web's taskListSort test run too. */
@Serializable
private data class TaskListRows(val order: List<Order>, val toggle: List<Toggle>) {
    @Serializable
    data class Order(val checked: List<Boolean>, val index: Int, val order: List<Int>)

    @Serializable
    data class Toggle(val name: String, val markdown: String, val line: Int, val result: String?)
}

/** The task on [line] ticked or unticked through the item the renderer shows. */
private fun toggled(markdown: String, line: Int): String? {
    val item = MarkdownBlocks.parse(markdown)
        .flatMap { (it as? MarkdownBlock.ListBlock)?.items.orEmpty() }
        .firstOrNull { it.line == line } ?: return null
    return TaskLists.toggle(markdown, item)
}

class TaskListsTest {
    private val rows = Fixtures.load<TaskListRows>("taskLists")

    @Test
    fun `ticks a task and moves it`() {
        for (row in rows.toggle) assertEquals(row.result, toggled(row.markdown, row.line), row.name)
    }

    @Test
    fun `a longer fence keeps a shorter one inside its code`() {
        val note = "````md\n```\n- [ ] A\n- [ ] B\n```\n````"
        assertEquals(listOf<MarkdownBlock>(MarkdownBlock.Code("```\n- [ ] A\n- [ ] B\n```")), MarkdownBlocks.parse(note))
        assertNull(toggled(note, 2))
    }

    @Test
    fun `indented code shows its tasks as text`() {
        val note = "    - [ ] example A\n    - [ ] example B"
        assertEquals(listOf<MarkdownBlock>(MarkdownBlock.Code("- [ ] example A\n- [ ] example B")), MarkdownBlocks.parse(note))
        assertNull(toggled(note, 0))
        // Indented under a list item, the same lines are still a nested list.
        val items = (MarkdownBlocks.parse("- [ ] P\n    - [ ] child").first() as MarkdownBlock.ListBlock).items
        assertEquals(listOf(false, false), items.map { it.checked })
    }

    @Test
    fun `refuses a line that changed underneath`() {
        val item = MarkdownListItem(0, "•", "A", checked = false, line = 0)
        assertNull(TaskLists.toggle("- [x] A", item))
        assertNull(TaskLists.toggle("- A", item))
        assertNull(TaskLists.toggle("", item))
        assertNull(TaskLists.toggle("- [ ] A", MarkdownListItem(0, "•", "A", line = 0)))
    }

    @Test
    fun `sorts as the web does`() {
        for (row in rows.order) assertEquals(row.order, TaskLists.sortedOrder(row.checked, row.index), "${row.checked}")
    }
}
