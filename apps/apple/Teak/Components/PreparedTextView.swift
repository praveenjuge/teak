import SwiftUI
import TeakCore
import TeakUI

/// A text file, drawn from what the server prepared: nothing is parsed or coloured here.
struct PreparedTextView: View {
    let text: PreparedText

    var body: some View {
        switch text {
        case let .code(code): CodePanel(code: code.withoutLastLineBreak)
        case let .document(blocks): PreparedBlocks(blocks: blocks).textSelection(.enabled)
        }
    }
}

private struct PreparedBlocks: View {
    let blocks: [PreparedBlock]
    var spacing: CGFloat = 12
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private static let style = Font.TextStyle.callout

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in view(for: block) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // Blocks hold blocks, so each view is erased where it would otherwise name itself.
    private func view(for block: PreparedBlock) -> AnyView {
        switch block {
        case let .heading(level, text):
            let style = MarkdownView.headingStyle(level)
            return AnyView(line(text, style, weight: .semibold).accessibilityAddTraits(.isHeader))
        case let .paragraph(text): return AnyView(line(text, Self.style))
        case let .code(code): return AnyView(CodePanel(code: code))
        case .rule: return AnyView(Divider())
        case let .quote(blocks):
            return AnyView(HStack(alignment: .top, spacing: 10) {
                Capsule().fill(.tertiary).frame(width: 3)
                PreparedBlocks(blocks: blocks).foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true))
        case let .list(items):
            return AnyView(VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in row(item) }
            })
        case let .table(rows): return AnyView(PreparedTable(rows: rows) { line($0, Self.style, weight: $1) })
        }
    }

    private func row(_ item: PreparedListItem) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let checked = item.checked {
                Image(icon: checked ? "square-check-solid" : "square")
                    .foregroundStyle(checked ? Color.accentColor : .secondary)
                    .accessibilityLabel(checked ? tr("native.notes.checked") : tr("native.notes.unchecked"))
                    .taskBoxBaseline()
            } else {
                Text(item.marker).foregroundStyle(.secondary).monospacedDigit()
            }
            PreparedBlocks(blocks: item.blocks, spacing: 6)
        }
        .font(.allo(Self.style))
    }

    private func line(_ spans: [PreparedSpan], _ style: Font.TextStyle, weight: Font.Weight? = nil) -> Text {
        Text(spans.reduce(into: AttributedString()) { $0 += styled($1, style, weight) })
            .font(.allo(style))
            .fontWeight(weight)
    }

    private func styled(_ span: PreparedSpan, _ style: Font.TextStyle, _ weight: Font.Weight?) -> AttributedString {
        var text = AttributedString(span.text)
        let size = Allo.pointSize(style, at: dynamicTypeSize)
        let weight = span.bold ? .bold : weight
        if span.code {
            text.font = .system(size: size * 0.9, weight: weight ?? .regular, design: .monospaced)
            text.backgroundColor = Color.primary.opacity(0.08)
        } else if span.italic {
            text.font = .alloOblique(size: size, weight: weight ?? .regular)
        } else if span.raised {
            text.font = .system(size: size * 0.7)
            text.baselineOffset = size * 0.35
        } else if span.bold {
            text.inlinePresentationIntent = .stronglyEmphasized
        }
        if span.strike { text.strikethroughStyle = .single }
        text.link = SafeURL.sanitize(span.link)
        return text
    }
}

private struct PreparedTable: View {
    let rows: [[PreparedCell]]
    let cell: ([PreparedSpan], Font.Weight?) -> Text

    var body: some View {
        ScrollView(.horizontal) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 { Divider() }
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, item in
                            view(item, weight: index == 0 ? .semibold : nil)
                        }
                    }
                    .background(index == 0 ? AnyShapeStyle(.fill.tertiary) : AnyShapeStyle(.clear))
                }
            }
            .clipShape(.rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.separator))
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("native.notes.table", count: max(rows.count - 1, 0)))
    }

    private func view(_ item: PreparedCell, weight: Font.Weight?) -> some View {
        let (alignment, text): (Alignment, TextAlignment) = switch item.align {
        case "center": (.center, .center)
        case "right": (.trailing, .trailing)
        default: (.leading, .leading)
        }
        return CappedWidth(maxWidth: 280) { cell(item.text, weight) }
            .multilineTextAlignment(text)
            .frame(minWidth: 48, maxWidth: .infinity, alignment: alignment)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
    }
}

/// Code in the web's colours (`sourceCodePreview.css`), on the same dark panel in both appearances.
private struct CodePanel: View {
    let code: PreparedCode
    @State private var chunks: [PreparedCode.Chunk] = []
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private static let chunkRows = 25
    private static let longRows = 200
    private static let maxColumns = 1000
    private static let style = Font.TextStyle.footnote

    var body: some View {
        panel
            .font(.system(Self.style, design: .monospaced))
            .textSelection(.enabled)
            .background(Color(red: 0.118, green: 0.118, blue: 0.118))
            .clipShape(.rect(cornerRadius: 12))
            .onChange(of: code, initial: true) { chunks = code.chunks(rows: Self.chunkRows, maxColumns: Self.maxColumns) }
    }

    @ViewBuilder private var panel: some View {
        if chunks.count * Self.chunkRows <= Self.longRows {
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: lineGap) { rows }.padding(12)
            }
        } else {
            // Long code scrolls on its own, as on the web, and only the rows on screen are drawn.
            ScrollView([.horizontal, .vertical]) {
                LazyVStack(alignment: .leading, spacing: lineGap) { rows }
                    .padding(12)
                    .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in max(width, codeWidth) }
            }
            .defaultScrollAnchor(.topLeading)
            .containerRelativeFrame(.vertical) { height, _ in height * 0.7 }
        }
    }

    private var rows: some View {
        ForEach(Array(chunks.enumerated()), id: \.offset) { _, chunk in Text(Self.colored(chunk.runs)).fixedSize() }
    }

    private var lineGap: CGFloat { Allo.lineGap(Self.style, at: dynamicTypeSize) }

    /// Lazy rows can't widen the panel as they appear, so it is as wide as the widest row from the start.
    private var codeWidth: CGFloat {
        CGFloat(chunks.map(\.columns).max() ?? 0) * Allo.pointSize(Self.style, at: dynamicTypeSize) * 0.62 + 24
    }

    private static func colored(_ runs: [PreparedCode.Run]) -> AttributedString {
        runs.reduce(into: AttributedString()) { text, run in
            var piece = AttributedString(run.text)
            piece.foregroundColor = color(run.color)
            text += piece
        }
    }

    private static func color(_ color: CodeColor) -> Color? {
        let hex = switch color {
        case .plain: "#9CDCFE"
        case .comment: "#6A9955"
        case .keyword: "#569CD6"
        case .number: "#B5CEA8"
        case .string: "#CE9178"
        case .title: "#DCDCAA"
        case .type: "#4EC9B0"
        case .selector: "#D7BA7D"
        }
        return Color(hex: hex)
    }
}
