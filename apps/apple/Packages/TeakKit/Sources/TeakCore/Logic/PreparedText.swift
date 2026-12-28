import Foundation

/// A text file as the server prepares it (`packages/shared/text/preparedText.ts`): Markdown already parsed and code
/// already coloured, so the app only draws. Notes keep `MarkdownBlocks`, since they are written offline.
public enum PreparedText: Equatable, Sendable {
    case document([PreparedBlock])
    case code(PreparedCode)

    /// The prepared version of a file, from its own signed link: one signature covers both.
    public static func url(_ signed: URL, view: String) -> URL? {
        guard var parts = URLComponents(url: signed, resolvingAgainstBaseURL: false), parts.host != nil else { return nil }
        parts.percentEncodedPath = "/__prepared/v1/\(view)\(parts.percentEncodedPath)"
        return parts.url
    }

    public init(json: Data) throws {
        self = switch try JSONDecoder().decode(Answer.self, from: json) {
        case let .markdown(nodes): .document(PreparedBlock.blocks(nodes))
        case let .code(code): .code(code)
        }
    }

    private enum Answer: Decodable {
        case markdown([PreparedNode])
        case code(PreparedCode)

        enum CodingKeys: CodingKey { case kind, nodes }
        enum Kind: String, Decodable { case markdown, code }

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            switch try container.decode(Kind.self, forKey: .kind) {
            case .markdown: self = .markdown(try container.decode([PreparedNode].self, forKey: .nodes))
            case .code: self = .code(try PreparedCode(from: decoder))
            }
        }
    }
}

/// What a piece of code is, in the order of `CODE_COLORS`.
public enum CodeColor: Int, Sendable { case plain, comment, keyword, number, string, title, type, selector }

public struct PreparedCode: Equatable, Sendable, Decodable {
    public let code: String
    /// Pairs over the code: a length in UTF-16 units, then a `CodeColor`.
    public let colors: [Int]?

    public init(code: String, colors: [Int]?) { (self.code, self.colors) = (code, colors) }

    /// Without the line break a file ends in, which would leave a blank row.
    public var withoutLastLineBreak: PreparedCode {
        code.last?.isNewline == true ? PreparedCode(code: String(code.dropLast()), colors: colors) : self
    }

    public struct Run: Equatable, Sendable {
        public var text: String
        public let color: CodeColor

        public init(_ text: String, _ color: CodeColor) { (self.text, self.color) = (text, color) }
    }

    public var runs: [Run] {
        guard let colors else { return code.isEmpty ? [] : [Run(code, .plain)] }
        var runs: [Run] = []
        var start = code.startIndex
        for pair in stride(from: 0, to: colors.count - 1, by: 2) {
            let end = code.utf16.index(start, offsetBy: colors[pair], limitedBy: code.endIndex) ?? code.endIndex
            if end > start { runs.append(Run(String(code[start..<end]), CodeColor(rawValue: colors[pair + 1]) ?? .plain)) }
            start = end
        }
        return runs
    }

    /// Rows of code to draw together, with their colours, and how many characters wide the widest is.
    public struct Chunk: Equatable, Sendable {
        public var runs: [Run] = []
        public var columns = 0

        public init(_ runs: [Run] = [], columns: Int = 0) { (self.runs, self.columns) = (runs, columns) }
    }

    /// The code in chunks, so only what is on screen is drawn. They stand one under the other, so the line end
    /// between two is left out. A row past `maxColumns` goes on in the next one.
    public func chunks(rows limit: Int, maxColumns: Int) -> [Chunk] {
        var chunks = [Chunk()]
        var (row, column) = (1, 0)
        for run in runs {
            var kept = ""
            func keep() {
                if !kept.isEmpty { chunks[chunks.count - 1].runs.append(Run(kept, run.color)) }
                kept = ""
            }
            func endRow() {
                column = 0
                if row < limit {
                    row += 1
                    kept += "\n"
                } else {
                    keep()
                    chunks.append(Chunk())
                    row = 1
                }
            }
            for character in run.text {
                if character.isNewline {
                    endRow()
                    continue
                }
                let width = Self.columns(character)
                if column > 0, column + width > maxColumns { endRow() }
                kept.append(character)
                column += width
                chunks[chunks.count - 1].columns = max(chunks[chunks.count - 1].columns, column)
            }
            keep()
        }
        return chunks
    }

    /// How much room a character takes: a tab goes to the next stop, and Chinese or an emoji is wider than a letter.
    private static func columns(_ character: Character) -> Int {
        guard let scalar = character.unicodeScalars.first else { return 0 }
        return scalar == "\t" ? 4 : scalar.value < 0x1100 ? 1 : 2
    }
}

public struct PreparedSpan: Equatable, Hashable, Sendable {
    public var text = ""
    public var bold = false
    public var italic = false
    public var strike = false
    public var code = false
    /// A footnote's number.
    public var raised = false
    public var link: String?

    public init(_ text: String = "", bold: Bool = false, italic: Bool = false, strike: Bool = false, code: Bool = false,
                raised: Bool = false, link: String? = nil) {
        (self.text, self.bold, self.italic, self.strike) = (text, bold, italic, strike)
        (self.code, self.raised, self.link) = (code, raised, link)
    }
}

public struct PreparedListItem: Equatable, Sendable {
    public let marker: String
    public let checked: Bool?
    public let blocks: [PreparedBlock]

    public init(marker: String, checked: Bool?, blocks: [PreparedBlock]) {
        (self.marker, self.checked, self.blocks) = (marker, checked, blocks)
    }
}

public struct PreparedCell: Equatable, Sendable {
    public let align: String?
    public let text: [PreparedSpan]

    public init(align: String?, text: [PreparedSpan]) { (self.align, self.text) = (align, text) }
}

public indirect enum PreparedBlock: Equatable, Sendable {
    case heading(level: Int, text: [PreparedSpan])
    case paragraph([PreparedSpan])
    case code(PreparedCode)
    case quote([PreparedBlock])
    case list([PreparedListItem])
    /// The first row is the header.
    case table([[PreparedCell]])
    case rule
}

/// One node of the server's Markdown: text, or an element.
enum PreparedNode: Decodable {
    case text(String)
    case element(Element)

    struct Element: Decodable {
        let tag: String
        let children: [PreparedNode]?
        let align: String?
        let alt: String?
        let checked: Bool?
        let code: String?
        let colors: [Int]?
        let href: String?
        let number: Int?
        let src: String?
        let start: Int?
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let text = try? container.decode(String.self) {
            self = .text(text)
        } else {
            self = .element(try container.decode(Element.self))
        }
    }

    var element: Element? { if case let .element(element) = self { element } else { nil } }
}

private extension [PreparedNode]? {
    var elements: [PreparedNode.Element] { (self ?? []).compactMap(\.element) }
}

extension PreparedBlock {
    static func blocks(_ nodes: [PreparedNode]?) -> [PreparedBlock] {
        var blocks: [PreparedBlock] = []
        var loose: [PreparedNode] = []
        func paragraph(_ nodes: [PreparedNode]?) {
            let text = spans(nodes)
            if !text.isEmpty { blocks.append(.paragraph(text)) }
        }
        func close(with block: PreparedBlock?) {
            paragraph(loose)
            loose = []
            if let block { blocks.append(block) }
        }
        for node in nodes ?? [] {
            guard let element = node.element else {
                loose.append(node)
                continue
            }
            let children = element.children
            switch element.tag {
            case "p":
                close(with: nil)
                paragraph(children)
            case "h1", "h2", "h3", "h4", "h5", "h6":
                close(with: .heading(level: element.tag.last?.wholeNumberValue ?? 6, text: spans(children)))
            case "hr": close(with: .rule)
            case "pre":
                var code = element.code ?? ""
                if code.hasSuffix("\n") { code.removeLast() }
                close(with: .code(PreparedCode(code: code, colors: element.colors)))
            case "blockquote": close(with: .quote(Self.blocks(children)))
            case "ul": close(with: list(children) { _ in "•" })
            case "ol": close(with: list(children) { "\((element.start ?? 1) + $0)." })
            case "notes":
                close(with: .rule)
                blocks.append(list(children) { "\($0 + 1)." })
            case "table": close(with: .table(rows(element).map(cells)))
            default: loose.append(node)
            }
        }
        close(with: nil)
        return blocks
    }

    private static func list(_ children: [PreparedNode]?, marker: (Int) -> String) -> PreparedBlock {
        .list(children.elements.enumerated().map { index, item in
            PreparedListItem(marker: marker(index), checked: checked(item.children), blocks: blocks(item.children))
        })
    }

    /// A task's box opens the item, or its first paragraph.
    private static func checked(_ children: [PreparedNode]?) -> Bool? {
        guard let first = children.elements.first else { return nil }
        return switch first.tag {
        case "check": first.checked
        case "p": checked(first.children)
        default: nil
        }
    }

    private static func rows(_ element: PreparedNode.Element) -> [PreparedNode.Element] {
        element.tag == "tr" ? [element] : element.children.elements.flatMap(rows)
    }

    private static func cells(_ row: PreparedNode.Element) -> [PreparedCell] {
        row.children.elements.map { PreparedCell(align: $0.align, text: spans($0.children)) }
    }

    private static func spans(_ nodes: [PreparedNode]?) -> [PreparedSpan] {
        var builder = SpanBuilder()
        builder.add(nodes, PreparedSpan())
        return builder.finish()
    }
}

/// Text as a page shows it: spaces and line ends run together, and only a `br` breaks a line.
private struct SpanBuilder {
    private var spans: [PreparedSpan] = []
    private var open = PreparedSpan()
    private var spaced = true

    mutating func add(_ nodes: [PreparedNode]?, _ style: PreparedSpan) {
        for node in nodes ?? [] {
            switch node {
            case let .text(text): append(text, style)
            case let .element(element): add(element, style)
            }
        }
    }

    private mutating func add(_ element: PreparedNode.Element, _ style: PreparedSpan) {
        var style = style
        switch element.tag {
        case "strong": style.bold = true
        case "em": style.italic = true
        case "del": style.strike = true
        case "code": style.code = true
        case "a": style.link = element.href
        case "img":
            let source = element.src ?? ""
            let alt = element.alt ?? ""
            style.link = style.link ?? source
            return append(alt.allSatisfy(\.isWhitespace) ? source : alt, style)
        case "br":
            trimEnd()
            open.text += "\n"
            spaced = true
            return
        case "noteRef":
            style.raised = true
            return append(element.number.map(String.init) ?? "", style)
        case "check", "noteBack": return
        default: break
        }
        add(element.children, style)
    }

    private mutating func append(_ text: String, _ style: PreparedSpan) {
        var current = open
        current.text = ""
        if current != style {
            close()
            open = style
        }
        var scalars = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            let space = scalar == " " || scalar == "\n" || scalar == "\t" || scalar == "\r"
            if !space { scalars.append(scalar) } else if !spaced { scalars.append(" ") }
            spaced = space
        }
        open.text += String(scalars)
    }

    private mutating func close() {
        if !open.text.isEmpty { spans.append(open) }
        open.text = ""
    }

    private mutating func trimEnd() {
        if open.text.hasSuffix(" ") {
            open.text.removeLast()
        } else if open.text.isEmpty, spans.last?.text.hasSuffix(" ") == true {
            spans[spans.count - 1].text.removeLast()
            if spans[spans.count - 1].text.isEmpty { spans.removeLast() }
        }
    }

    mutating func finish() -> [PreparedSpan] {
        trimEnd()
        close()
        return spans
    }
}
