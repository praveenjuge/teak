import Foundation
import Testing
@testable import TeakCore


struct LinkDetectionRows: Decodable, Sendable {
    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let content: String
        let url: String?
        let cleanedContent: String
        var testDescription: String { content }
    }

    let extract: [Row]

    static let shared = Fixtures.load("linkDetection", as: LinkDetectionRows.self)
}

struct UrlHostRows: Decodable, Sendable {
    struct Normalize: Decodable, Sendable, CustomTestStringConvertible {
        let input: String
        let host: String?
        var testDescription: String { input }
    }

    struct Display: Decodable, Sendable, CustomTestStringConvertible {
        let host: String
        let display: String
        var testDescription: String { host }
    }

    let normalize: [Normalize]
    let display: [Display]

    static let shared = Fixtures.load("urlHost", as: UrlHostRows.self)
}

struct SearchTokenRows: Decodable, Sendable {
    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let token: String
        let kind: String
        let value: String
        var testDescription: String { token }
    }

    let classify: [Row]

    static let shared = Fixtures.load("searchTokens", as: SearchTokenRows.self)
}

struct BulkTagRows: Decodable, Sendable {
    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let text: String
        let tags: [String]
        let error: String?
        var testDescription: String { String(text.prefix(40)) }
    }

    let rows: [Row]

    static let shared = Fixtures.load("bulkTags", as: BulkTagRows.self)
}

struct FileNameRows: Decodable, Sendable {
    let valid: [String]
    let invalid: [String]

    static let shared = Fixtures.load("fileNames", as: FileNameRows.self)
}

struct FileTypeRows: Decodable, Sendable {
    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let fileName: String
        let mimeType: String
        let format: String?
        let kept: String?
        var testDescription: String { "\(fileName) as \(mimeType)" }
    }

    let rows: [Row]

    static let shared = Fixtures.load("fileTypes", as: FileTypeRows.self)
}

struct AppVersionRows: Decodable, Sendable {
    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let current: String
        let minimum: String
        let below: Bool
        var testDescription: String { "\(current) against \(minimum)" }
    }

    let below: [Row]

    static let shared = Fixtures.load("appVersions", as: AppVersionRows.self)
}

struct TagRows: Decodable, Sendable {
    struct Hidden: Decodable, Sendable, CustomTestStringConvertible {
        let tags: [String]
        let hidden: Bool
        var testDescription: String { tags.joined(separator: ", ") }
    }

    struct Hint: Decodable, Sendable, CustomTestStringConvertible {
        let before: [String]
        let added: String
        let hides: Bool
        var testDescription: String { "\(before) + \(added)" }
    }

    struct Name: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let error: String?
        var testDescription: String { String(name.prefix(20)) }
    }

    let hidden: [Hidden]
    let hint: [Hint]
    let names: [Name]

    static let shared = Fixtures.load("tags", as: TagRows.self)
}

struct ExifRows: Decodable, Sendable {
    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let exif: ImageExif
        let fields: [[String]]
        var testDescription: String { name }
    }

    let rows: [Row]

    static let shared = Fixtures.load("exif", as: ExifRows.self)
}

struct PaletteRows: Decodable, Sendable {
    struct Typed: Decodable, Sendable, CustomTestStringConvertible {
        let input: String
        let hex: String?
        var testDescription: String { "\"\(input)\"" }
    }

    struct Editing: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let colors: [String]
        let type: CardType?
        let deleted: Bool?
        let canAdd: Bool
        let canRemove: Bool
        var testDescription: String { name }
    }

    struct Contains: Decodable, Sendable, CustomTestStringConvertible {
        let colors: [String]
        let input: String
        let contains: Bool
        var testDescription: String { "\(colors) has \(input)" }
    }

    let typed: [Typed]
    let editing: [Editing]
    let contains: [Contains]

    static let shared = Fixtures.load("palette", as: PaletteRows.self)

    static func card(_ colors: [String], type: CardType = .palette, deleted: Bool = false) -> Card {
        Card(id: "card1", type: type, isDeleted: deleted, colors: colors.map { CardColor(hex: $0) })
    }
}

struct FileFactRows: Decodable, Sendable {
    struct Size: Decodable, Sendable, CustomTestStringConvertible {
        let bytes: Double
        let locale: String
        let text: String
        var testDescription: String { "\(bytes) in \(locale)" }
    }

    struct Duration: Decodable, Sendable, CustomTestStringConvertible {
        let seconds: Double
        let text: String
        var testDescription: String { "\(seconds) s" }
    }

    let sizes: [Size]
    let durations: [Duration]

    static let shared = Fixtures.load("fileFacts", as: FileFactRows.self)
}

struct SearchSuggestionRows: Decodable, Sendable {
    struct Suggested: Decodable, Sendable, Equatable {
        let group: String
        let insert: String
        let complete: Bool
    }

    struct Row: Decodable, Sendable, CustomTestStringConvertible {
        let text: String
        let suggestions: [Suggested]
        var testDescription: String { "\"\(text)\"" }
    }

    let rows: [Row]

    static let shared = Fixtures.load("searchSuggestions", as: SearchSuggestionRows.self)
}

struct BlockRow: Codable, Sendable, Equatable {
    struct Item: Codable, Sendable, Equatable {
        var depth: Int
        var marker: String
        var text: String
        var checked: Bool?
        var line: Int
    }

    var type: String
    var level: Int?
    var text: String?
    var items: [Item]?
    var header: [String]?
    var rows: [[String]]?

    init(_ block: MarkdownBlock) {
        switch block {
        case let .heading(level, text): self.init(type: "heading", level: level, text: text)
        case let .list(items):
            self.init(type: "list", items: items.map {
                Item(depth: $0.depth, marker: $0.marker, text: $0.text, checked: $0.checked, line: $0.line)
            })
        case let .table(table): self.init(type: "table", header: table.header, rows: table.rows)
        case let .quote(text): self.init(type: "quote", text: text)
        case let .code(text): self.init(type: "code", text: text)
        case .rule: self.init(type: "rule")
        case let .paragraph(text): self.init(type: "paragraph", text: text)
        }
    }

    init(type: String, level: Int? = nil, text: String? = nil, items: [Item]? = nil, header: [String]? = nil,
         rows: [[String]]? = nil) {
        (self.type, self.level, self.text, self.items, self.header, self.rows) = (type, level, text, items, header, rows)
    }
}

struct MarkdownBlockRows: Decodable, Sendable {
    struct Parse: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let markdown: String
        let blocks: [BlockRow]
        var testDescription: String { name }
    }

    struct Plain: Decodable, Sendable, CustomTestStringConvertible {
        let markdown: String
        let text: String
        var testDescription: String { markdown }
    }

    let parse: [Parse]
    let plainText: [Plain]

    static let shared = Fixtures.load("markdownBlocks", as: MarkdownBlockRows.self)
}

@Suite(.english) struct SharedFixtureTests {
    @Test(arguments: MarkdownBlockRows.shared.parse)
    func splitsANoteIntoTheBlocksTheAppsShow(_ row: MarkdownBlockRows.Parse) {
        #expect(MarkdownBlocks.parse(row.markdown).map(BlockRow.init) == row.blocks)
    }

    @Test(arguments: MarkdownBlockRows.shared.plainText)
    func previewsANoteWithoutItsSyntax(_ row: MarkdownBlockRows.Plain) {
        #expect(MarkdownBlocks.plainText(row.markdown) == row.text)
    }

    @Test(arguments: SearchSuggestionRows.shared.rows)
    func suggestsWhatTheWebSuggests(_ row: SearchSuggestionRows.Row) {
        let built = SearchSuggestions.build(for: row.text).map {
            SearchSuggestionRows.Suggested(group: $0.group, insert: $0.insert, complete: $0.complete)
        }
        #expect(built == row.suggestions)
    }

    @Test(arguments: FileFactRows.shared.sizes)
    func showsFileSizesAsTheWebDoes(_ row: FileFactRows.Size) {
        #expect(CardSheet.formatFileSize(row.bytes, locale: Locale(identifier: row.locale)) == row.text)
    }

    @Test(arguments: FileFactRows.shared.durations)
    func showsLengthsAsTheWebDoes(_ row: FileFactRows.Duration) {
        #expect(CardSheet.formatDuration(row.seconds) == row.text)
    }

    @Test(arguments: PaletteRows.shared.typed)
    func readsTheHexCodesTheServerTakes(_ row: PaletteRows.Typed) {
        #expect(PaletteEdit.normalizedHex(row.input) == row.hex)
    }

    @Test(arguments: PaletteRows.shared.editing)
    func editsAPaletteWhenTheServerWould(_ row: PaletteRows.Editing) {
        let card = PaletteRows.card(row.colors, type: row.type ?? .palette, deleted: row.deleted ?? false)
        #expect(PaletteEdit.canAdd(card) == row.canAdd)
        #expect(PaletteEdit.canRemove(card) == row.canRemove)
    }

    @Test(arguments: PaletteRows.shared.contains)
    func findsAColorHoweverItIsWritten(_ row: PaletteRows.Contains) {
        #expect(PaletteEdit.contains(PaletteRows.card(row.colors), row.input) == row.contains)
    }

    @Test(arguments: ExifRows.shared.rows)
    func showsTheCameraFactsTheWebShows(_ row: ExifRows.Row) {
        let expected = row.fields.map { DetailRow(tr("native.details.\($0[0])"), $0[1]) }
        #expect(ExifFacts.rows(row.exif, locale: Locale(identifier: "en_US")) == expected)
    }

    @Test(arguments: TagRows.shared.hidden)
    func hidesCardsTaggedSecretOrHidden(_ row: TagRows.Hidden) {
        #expect(HiddenTags.isHiddenTagList(row.tags) == row.hidden)
    }

    @Test(arguments: TagRows.shared.hint)
    func saysWhenATagHidesACardThatWasShowing(_ row: TagRows.Hint) {
        #expect((HiddenTags.addedHint(before: row.before, after: row.before + [row.added]) != nil) == row.hides)
    }

    @Test(arguments: TagRows.shared.names)
    func refusesTheTagNamesTheBackendRefuses(_ row: TagRows.Name) {
        #expect(TagOperations.invalidName(row.name) == row.error.flatMap(TagOperations.message))
    }

    @Test(arguments: AppVersionRows.shared.below)
    func asksForAnUpdateWhenTheBackendWould(_ row: AppVersionRows.Row) {
        #expect(AppVersion.isBelow(row.current, minimum: row.minimum) == row.below)
    }

    @Test(arguments: LinkDetectionRows.shared.extract)
    func extractsTheURLTheWebWould(_ row: LinkDetectionRows.Row) {
        let (url, content) = LinkDetection.extractURL(row.content)
        #expect(url == row.url, "\(row.content)")
        #expect(content == row.cleanedContent, "\(row.content)")
    }

    @Test(arguments: UrlHostRows.shared.normalize)
    func readsASiteTheWayTheBackendDoes(_ row: UrlHostRows.Normalize) {
        #expect(UrlHost.normalize(row.input) == row.host, "\(row.input)")
    }

    @Test(arguments: UrlHostRows.shared.display)
    func showsPunycodeHostsInUnicode(_ row: UrlHostRows.Display) {
        #expect(UrlHost.forDisplay(row.host) == row.display, "\(row.host)")
    }

    @Test(arguments: SearchTokenRows.shared.classify)
    func readsStyleColorAndHexWordsAsTheWebDoes(_ row: SearchTokenRows.Row) {
        let token = SearchTokens.classify(row.token)
        let kinds: [String: SearchToken.Kind] = ["style": .style, "hue": .hue, "hex": .hex]
        if let kind = kinds[row.kind] {
            #expect(token.kind == kind, "\(row.token)")
            #expect(token.value == row.value, "\(row.token)")
        } else {
            #expect(!kinds.values.contains(token.kind), "\(row.token) is a word")
        }
    }

    @Test(arguments: BulkTagRows.shared.rows)
    func takesTheTagsTheBackendTakes(_ row: BulkTagRows.Row) {
        let parsed = BulkTags.parse(row.text)
        #expect(parsed.tags == row.tags)
        #expect(parsed.canAdd == (row.error == nil))
        switch row.error {
        case "NAME_TOO_LONG": #expect(parsed.error == "Tags can be at most 64 characters")
        case "TOO_MANY_TAGS": #expect(parsed.error == "Choose at most 20 tags at a time.")
        default: #expect(parsed.error == nil)
        }
    }

    @Test(arguments: FileTypeRows.shared.rows)
    func keepsAFileUnderTheTypeTheBackendKeeps(row: FileTypeRows.Row) {
        #expect(FileFormats.infer(fileName: row.fileName, mimeType: row.mimeType)?.id == row.format)
        #expect(FileFormats.uploadMimeType(fileName: row.fileName, mimeType: row.mimeType) == row.kept)
    }

    @Test func takesTheFileNamesTheBackendTakes() {
        for name in FileNameRows.shared.valid {
            #expect(FileFormats.validFileName(name) == name.trimmingCharacters(in: .whitespacesAndNewlines), "\(name)")
        }
        for name in FileNameRows.shared.invalid {
            #expect(FileFormats.validFileName(name) == nil, "\(name)")
        }
    }
}
