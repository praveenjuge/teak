import Foundation
import Testing
@testable import TeakCore

struct PreparedTextRows: Decodable, Sendable {
    struct Link: Decodable, Sendable, CustomTestStringConvertible {
        let signed: String
        let view: String
        let url: String
        var testDescription: String { view }
    }

    struct Markdown: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let prepared: Raw
        let blocks: [BlockRow]
        var testDescription: String { name }
    }

    struct Code: Decodable, Sendable, CustomTestStringConvertible {
        let language: String?
        let code: String
        let prepared: Raw
        var testDescription: String { language ?? "plain" }
    }

    let links: [Link]
    let markdown: [Markdown]
    let code: [Code]

    static let shared = Fixtures.load("preparedText", as: PreparedTextRows.self)

    /// Any JSON, written back out as the server's answer.
    enum Raw: Codable, Sendable {
        case null, flag(Bool), number(Int), text(String), list([Raw]), object([String: Raw])

        init(from decoder: any Decoder) throws {
            let container = try decoder.singleValueContainer()
            if container.decodeNil() {
                self = .null
            } else if let flag = try? container.decode(Bool.self) {
                self = .flag(flag)
            } else if let number = try? container.decode(Int.self) {
                self = .number(number)
            } else if let text = try? container.decode(String.self) {
                self = .text(text)
            } else if let list = try? container.decode([Raw].self) {
                self = .list(list)
            } else {
                self = .object(try container.decode([String: Raw].self))
            }
        }

        func encode(to encoder: any Encoder) throws {
            var container = encoder.singleValueContainer()
            switch self {
            case .null: try container.encodeNil()
            case let .flag(value): try container.encode(value)
            case let .number(value): try container.encode(value)
            case let .text(value): try container.encode(value)
            case let .list(value): try container.encode(value)
            case let .object(value): try container.encode(value)
            }
        }
    }

    struct SpanRow: Decodable, Sendable {
        let text: String
        let bold, italic, strike, code, raised: Bool?
        let link: String?

        var span: PreparedSpan {
            PreparedSpan(text, bold: bold ?? false, italic: italic ?? false, strike: strike ?? false, code: code ?? false,
                         raised: raised ?? false, link: link)
        }
    }

    struct BlockRow: Decodable, Sendable {
        struct Item: Decodable, Sendable {
            let marker: String
            let checked: Bool?
            let blocks: [BlockRow]
        }

        struct Cell: Decodable, Sendable {
            let align: String?
            let text: [SpanRow]
        }

        let block: PreparedBlock

        enum CodingKeys: CodingKey { case type, level, text, colors, blocks, items, rows }

        init(from decoder: any Decoder) throws {
            let row = try decoder.container(keyedBy: CodingKeys.self)
            let type = try row.decode(String.self, forKey: .type)
            func spans() throws -> [PreparedSpan] { try row.decode([SpanRow].self, forKey: .text).map(\.span) }
            switch type {
            case "heading": block = .heading(level: try row.decode(Int.self, forKey: .level), text: try spans())
            case "paragraph": block = .paragraph(try spans())
            case "code":
                block = .code(PreparedCode(code: try row.decode(String.self, forKey: .text),
                                           colors: try row.decodeIfPresent([Int].self, forKey: .colors)))
            case "quote": block = .quote(try row.decode([BlockRow].self, forKey: .blocks).map(\.block))
            case "list":
                block = .list(try row.decode([Item].self, forKey: .items).map {
                    PreparedListItem(marker: $0.marker, checked: $0.checked, blocks: $0.blocks.map(\.block))
                })
            case "table":
                block = .table(try row.decode([[Cell]].self, forKey: .rows).map { cells in
                    cells.map { PreparedCell(align: $0.align, text: $0.text.map(\.span)) }
                })
            case "rule": block = .rule
            default:
                throw DecodingError.dataCorruptedError(forKey: .type, in: row, debugDescription: "Unknown block \(type)")
            }
        }
    }
}

@Suite(.english) struct PreparedTextTests {
    @Test(arguments: PreparedTextRows.shared.links)
    func asksForThePreparedVersionWithTheFilesOwnLink(_ row: PreparedTextRows.Link) throws {
        #expect(PreparedText.url(try #require(URL(string: row.signed)), view: row.view)?.absoluteString == row.url)
    }

    @Test(arguments: PreparedTextRows.shared.markdown)
    func turnsPreparedMarkdownIntoTheBlocksTheAppDraws(_ row: PreparedTextRows.Markdown) throws {
        #expect(try PreparedText(json: JSONEncoder().encode(row.prepared)) == .document(row.blocks.map(\.block)))
    }

    @Test(arguments: PreparedTextRows.shared.code)
    func keepsAllOfTheCodeInItsColors(_ row: PreparedTextRows.Code) throws {
        guard case let .code(code) = try PreparedText(json: JSONEncoder().encode(row.prepared)) else {
            Issue.record("Not code")
            return
        }
        #expect(code.code == row.code)
        #expect(code.runs.map(\.text).joined() == row.code)
        #expect(code.runs.contains { $0.color != .plain } == (row.language != nil))
    }

    @Test func cutsCodeIntoChunksOfWholeRowsEachWithItsColors() {
        let code = PreparedCode(code: "a\nbc\nd", colors: [3, 1, 3, 2])
        #expect(code.chunks(rows: 2, maxColumns: 100) == [
            .init([.init("a\nb", .comment), .init("c", .keyword)], columns: 2),
            .init([.init("d", .keyword)], columns: 1),
        ])
    }

    @Test func goesOnInTheNextRowAfterAVeryLongOneWithoutSplittingAnEmoji() {
        func rows(_ code: String) -> [String] {
            PreparedCode(code: code, colors: nil).chunks(rows: 1, maxColumns: 5).map { $0.runs.map(\.text).joined() }
        }
        #expect(rows("abcd😀ef\n\ng") == ["abcd", "😀ef", "", "g"])
        #expect(rows("") == [""])
    }

    @Test func leavesRoomForTabsAndWideCharacters() {
        #expect(PreparedCode(code: "\ta\n漢字é", colors: nil).chunks(rows: 25, maxColumns: 100).map(\.columns) == [5])
    }

    @Test func leavesNoBlankRowUnderAFile() {
        let code = PreparedCode(code: "a\nb\n", colors: [4, 1])
        #expect(code.withoutLastLineBreak.runs == [.init("a\nb", .comment)])
        #expect(PreparedCode(code: "a\r\n", colors: nil).withoutLastLineBreak.code == "a")
        #expect(PreparedCode(code: "a\n\n", colors: nil).withoutLastLineBreak.code == "a\n")
        #expect(PreparedCode(code: "a", colors: nil).withoutLastLineBreak.code == "a")
    }

    @Test func refusesAKindItDoesNotKnow() {
        #expect(throws: (any Error).self) { try PreparedText(json: Data(#"{"kind":"slides"}"#.utf8)) }
    }

    @Test(arguments: [
        ("a.mdx", "mdx", "markdown"), ("a.tsx", "tsx", "code-tsx"), ("a.yaml", nil, "code-plain"), ("a.pdf", nil, nil),
    ] as [(String, String?, String?)])
    func asksForTheViewThatFitsTheFile(name: String, language: String?, view: String?) {
        #expect(CardSheet.preparedView(Self.file(name, language)) == view)
    }

    private static func file(_ name: String, _ language: String?) -> Card {
        Card(id: "card1", type: .document, content: "", createdAt: 0, fileMetadata: FileMetadata(fileName: name, language: language))
    }
}
