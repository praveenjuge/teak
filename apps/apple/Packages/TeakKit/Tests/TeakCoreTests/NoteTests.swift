import Foundation
import Testing
@testable import TeakCore

// Tables and task lists in notes. The rows mirror Android's NoteBlocksTest and TaskListsTest, and the ticking rows
// mirror apps/web/src/components/text-editor/__tests__/taskListSort.test.ts. Keep them in step.

private let linkId = "k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b"

@Suite(.english) struct NoteTableTests {
    @Test func readsAGFMTableWithAHeaderRow() {
        let note = "| Plan | Price |\n| --- | --- |\n| Free | $0 |\n| Pro | **$8** |"
        #expect(MarkdownBlocks.parse(note) == [
            .table(MarkdownTable(header: ["Plan", "Price"], rows: [["Free", "$0"], ["Pro", "**$8**"]])),
        ])
    }

    @Test func readsATableWithoutOuterPipesOrBodyRows() {
        #expect(MarkdownBlocks.parse("Plan | Price\n--|--") == [.table(MarkdownTable(header: ["Plan", "Price"], rows: []))])
    }

    @Test func keepsEveryColumnOfAWideTable() {
        let header = (1 ... 12).map { "Column \($0)" }
        let row = (1 ... 12).map { "Value \($0)" }
        let note = ["| \(header.joined(separator: " | ")) |", "|\(Array(repeating: " --- |", count: 12).joined())",
                    "| \(row.joined(separator: " | ")) |"].joined(separator: "\n")
        #expect(MarkdownBlocks.parse(note) == [.table(MarkdownTable(header: header, rows: [row]))])
    }

    @Test(arguments: [
        ("a ragged row", "| a | b |\n| - | - |\n| 1 |"),
        ("an aligned column", "| a | b |\n| :- | - |\n| 1 | 2 |"),
        ("a header wider than its rows", "| a | b | c |\n| - | - | - |\n| 1 | 2 |"),
    ])
    func keepsATableTheWebKeepsLiteral(_ name: String, note: String) {
        #expect(MarkdownBlocks.parse(note) == [.code(note)])
    }

    @Test func keepsATableNestedInAListLiteral() {
        #expect(MarkdownBlocks.parse("- Item\n  | a | b |\n  | - | - |") == [
            .list([MarkdownListItem(depth: 0, marker: "•", text: "Item", line: 0)]),
            .code("  | a | b |\n  | - | - |"),
        ])
        #expect(MarkdownBlocks.parse("- Item\n\n  | a | b |\n  | - | - |").last == .code("  | a | b |\n  | - | - |"))
    }

    @Test func leavesATableInAQuoteAsQuoteText() {
        #expect(MarkdownBlocks.parse("> | a | b |\n> | - | - |") == [.quote("| a | b |\n| - | - |")])
    }

    @Test func keepsCardLinksAndEscapedPipesInsideCells() {
        let note = "| Card | Note |\n| --- | --- |\n| [[Plan\\|teak:\(linkId)]] | a \\| b |"
        guard case let .table(table) = MarkdownBlocks.parse(note).first else {
            Issue.record("Expected a table")
            return
        }
        #expect(table.rows == [["[[Plan|teak:\(linkId)]]", "a | b"]])
        #expect(CardLinks.matches(table.rows[0][0]).map(\.id) == [linkId])
    }

    @Test func startsATableAfterAParagraphAndBackToBack() {
        let note = "Intro\n| a |\n| - |\n| 1 |\n\n| b |\n| - |\n| 2 |"
        #expect(MarkdownBlocks.parse(note) == [
            .paragraph("Intro"),
            .table(MarkdownTable(header: ["a"], rows: [["1"]])),
            .table(MarkdownTable(header: ["b"], rows: [["2"]])),
        ])
    }

    @Test func leavesALineOfDashesAsARule() {
        #expect(MarkdownBlocks.parse("Title\n---") == [.paragraph("Title"), .rule])
    }

    @Test func readsATableOnATileAsTheWebDoes() {
        #expect(MarkdownBlocks.plainText("| Plan | Price |\n| --- | --- |\n| **Free** |  |") == "Plan · Price / Free")
    }
}

@Suite(.english) struct NoteTaskTests {
    @Test func readsTaskItemsInAMixedList() {
        let note = "- [ ] Buy milk\n- [x] Call mom\n  * [X] Nested\n- plain\n- [ ]\n1. [ ] numbered"
        #expect(MarkdownBlocks.parse(note) == [.list([
            MarkdownListItem(depth: 0, marker: "•", text: "Buy milk", checked: false, line: 0),
            MarkdownListItem(depth: 0, marker: "•", text: "Call mom", checked: true, line: 1),
            MarkdownListItem(depth: 1, marker: "•", text: "Nested", checked: true, line: 2),
            MarkdownListItem(depth: 0, marker: "•", text: "plain", line: 3),
            MarkdownListItem(depth: 0, marker: "•", text: "[ ]", line: 4),
            MarkdownListItem(depth: 0, marker: "1.", text: "[ ] numbered", line: 5),
        ])])
    }

    @Test func countsLinesFromTheTopOfTheNote() {
        guard case let .list(items) = MarkdownBlocks.parse("# Today\r\n\r\n- [ ] Plan").last else {
            Issue.record("Expected a list")
            return
        }
        #expect(items.map(\.line) == [2])
    }

    @Test func aLongerFenceKeepsAShorterOneInsideItsCode() {
        let note = "````md\n```\n- [ ] A\n- [ ] B\n```\n````"
        #expect(MarkdownBlocks.parse(note) == [.code("```\n- [ ] A\n- [ ] B\n```")])
        #expect(toggled(note, line: 2) == nil)
    }

    @Test func indentedCodeShowsItsTasksAsText() {
        let note = "    - [ ] example A\n    - [ ] example B"
        #expect(MarkdownBlocks.parse(note) == [.code("- [ ] example A\n- [ ] example B")])
        #expect(toggled(note, line: 0) == nil)
        guard case let .list(items) = MarkdownBlocks.parse("- [ ] P\n    - [ ] child").first else {
            Issue.record("Expected a list")
            return
        }
        #expect(items.map(\.checked) == [false, false])
    }
}

private func toggled(_ markdown: String, line: Int) -> String? {
    let items = MarkdownBlocks.parse(markdown).flatMap { block -> [MarkdownListItem] in
        if case let .list(items) = block { return items }
        return []
    }
    guard let item = items.first(where: { $0.line == line }) else { return nil }
    return TaskLists.toggle(markdown, item: item)
}

/// Rows from `packages/shared/__tests__/fixtures/taskLists.json`, which the web and Android run too.
struct TaskListRows: Decodable, Sendable {
    struct Order: Decodable, Sendable, CustomTestStringConvertible {
        let checked: [Bool]
        let index: Int
        let order: [Int]
        var testDescription: String { "\(checked) toggling \(index)" }
    }

    struct Toggle: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let markdown: String
        let line: Int
        let result: String?
        var testDescription: String { name }
    }

    let order: [Order]
    let toggle: [Toggle]

    static let shared = Fixtures.load("taskLists", as: TaskListRows.self)
}

@Suite(.english) struct TaskListTests {
    @Test(arguments: TaskListRows.shared.toggle)
    func ticksATaskAndMovesIt(_ row: TaskListRows.Toggle) {
        #expect(toggled(row.markdown, line: row.line) == row.result)
    }

    @Test func refusesALineThatChangedUnderneath() {
        let item = MarkdownListItem(depth: 0, marker: "•", text: "A", checked: false, line: 0)
        #expect(TaskLists.toggle("- [x] A", item: item) == nil)
        #expect(TaskLists.toggle("- A", item: item) == nil)
        #expect(TaskLists.toggle("", item: item) == nil)
        #expect(TaskLists.toggle("- [ ] A", item: MarkdownListItem(depth: 0, marker: "•", text: "A", line: 0)) == nil)
    }

    @Test(arguments: TaskListRows.shared.order)
    func sortsAsTheWebDoes(_ row: TaskListRows.Order) {
        #expect(TaskLists.sortedOrder(row.checked, index: row.index) == row.order)
    }
}
