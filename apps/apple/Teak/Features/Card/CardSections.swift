import SwiftUI
import TeakCore
import TeakUI

struct LibraryFilterAction {
    var tag: (String) -> Void = { _ in }
    var type: (CardType) -> Void = { _ in }
}

extension EnvironmentValues {
    @Entry var filterLibrary = LibraryFilterAction()
}

struct CardSections: View {
    let card: Card
    var backlinks: [LinkedCard] = []
    var hasMoreBacklinks = false
    var folderNames: [String] = []
    var openCard: (String) -> Void = { _ in }
    var openSource: (URL) -> Void = { _ in }
    var editFolders: (() -> Void)?
    var suggestedTags: SuggestedTagActions?
    @Environment(\.filterLibrary) private var filterLibrary
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let notes = card.notes?.trimmingCharacters(in: .whitespacesAndNewlines), !notes.isEmpty {
            Section(tr("native.card.sections.notes")) { paragraph(notes) }
        }
        let tags = (card.tags ?? []).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let suggested = CardEdit.suggestedTags(card)
        if !tags.isEmpty || !suggested.isEmpty {
            Section(tr("native.card.sections.tags")) {
                TagRow(tags: tags, suggested: suggested, actions: suggestedTags, onTag: searchTag)
            }
        }
        summary
        if let transcript = card.aiTranscript?.trimmingCharacters(in: .whitespacesAndNewlines), !transcript.isEmpty {
            Section(tr("native.card.sections.transcript")) { paragraph(transcript) }
        }
        linkMedia
        linkedFrom
        info
    }

    private func paragraph(_ text: String) -> some View {
        Text(text).textSelection(.enabled)
    }

    private func searchTag(_ tag: String) {
        filterLibrary.tag(tag)
        dismiss()
    }

    @ViewBuilder private var linkMedia: some View {
        let media = card.type == .link ? CardSheet.linkMedia(card) : []
        if media.count > 1 {
            Section(tr("native.card.sections.media")) {
                VStack(spacing: 8) {
                    ForEach(media, id: \.url) { item in
                        RemoteImage(item.url, contentMode: .fit)
                            .aspectRatio(item.width.flatMap { width in item.height.map { width / max($0, 1) } } ?? 4.0 / 3.0,
                                         contentMode: .fit)
                            .frame(maxHeight: 520)
                            .clipShape(.rect(cornerRadius: 12))
                    }
                }
            }
        }
    }

    @ViewBuilder private var summary: some View {
        let text = card.aiSummary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let colors = card.type.showsSummaryColors ? (card.colors ?? []).prefix(8).map(\.hex) : []
        if !text.isEmpty || !colors.isEmpty {
            Section(tr("native.card.sections.summary")) {
                if !text.isEmpty { paragraph(text) }
                if !colors.isEmpty { ChipRow(colors: colors) }
            }
        }
    }

    private var linkRows: [DetailRow] {
        guard card.type == .link else { return [] }
        var rows = CardSheet.linkFacts(card)
        if let price = card.metadata?.linkCategory?.price { rows.insert(DetailRow(tr("native.details.price"), price.formatted()), at: 0) }
        if let published = PublishedDate.format(card.metadata?.linkPreview?.publishedAt) {
            rows.append(DetailRow(tr("native.details.published"), published))
        }
        if let minutes = card.readingMinutes {
            rows.append(DetailRow(tr("native.details.readingTime"), tr("native.details.readingMinutes", count: minutes)))
        }
        return rows
    }

    @ViewBuilder private var linkedFrom: some View {
        if !backlinks.isEmpty {
            Section(tr("native.card.sections.linkedFrom")) {
                ForEach(backlinks) { linked in
                    Button { openCard(linked.id) } label: {
                        DisclosedRow { Label(linked.title, icon: linked.type.symbol) }
                    }
                    .buttonStyle(.plain)
                }
                if hasMoreBacklinks { Text(tr("native.card.backlinksMore")).foregroundStyle(.secondary) }
            }
        }
    }

    private var info: some View {
        let exif = card.type == .image ? ExifFacts.rows(card.fileMetadata?.exif) : []
        let shownAbove: Set<String> = card.type == .link
            ? [tr("native.details.type"), tr("native.details.website"), tr("native.details.description")]
            : [tr("native.details.type")]
        let details = linkRows + CardSheet.detailRows(card).filter { !shownAbove.contains($0.label) } + exif
            + [DetailRow(tr("native.details.created"), CardSheet.formatTimestamp(card.createdAt)),
               DetailRow(tr("native.details.updated"), CardSheet.formatTimestamp(card.updatedAt))]
        return Section(tr("native.card.sections.info")) {
            Button {
                filterLibrary.type(card.type)
                dismiss()
            } label: {
                DisclosedRow {
                    LabeledContent(tr("native.details.type")) {
                        HStack(spacing: 6) {
                            Image(icon: card.type.symbol).accessibilityHidden(true)
                            Text(card.type.label)
                        }
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint(tr("native.card.showsType"))
            if let editFolders {
                Button(action: editFolders) {
                    DisclosedRow { LabeledContent(tr("native.card.sections.folders"), value: folderSummary) }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(folderNames.isEmpty ? tr("native.card.folderRow.addLabel") : tr("native.card.folderRow.inFolders", folderNames.formatted(.list(type: .and).locale(AppLanguage.locale))))
            }
            source
            ForEach(details, id: \.self) { row in
                LabeledContent(row.label) {
                    Text(row.value).multilineTextAlignment(.trailing).textSelection(.enabled)
                }
                .contextMenu {
                    Button(tr("native.card.copyRow", row.label), icon: "copy") { Pasteboard.copy(row.value) }
                }
            }
        }
    }

    @ViewBuilder private var source: some View {
        if let host = CardSourceRow.host(card.sourceUrl) {
            Button {
                if let url = SafeURL.sanitize(card.sourceUrl) { openSource(url) }
            } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tr("native.card.source.from", host))
                        if let title = card.sourceTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
                            Text(title).font(.allo(.footnote)).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                    Spacer(minLength: 8)
                    Image(icon: "arrow-up-right")
                        .font(.allo(.footnote).weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(card.sourceUrl ?? "")
            .accessibilityIdentifier("detail.source")
        }
    }

    private var folderSummary: String {
        guard let first = folderNames.first else { return tr("native.card.folderRow.add") }
        return folderNames.count > 1 ? tr("native.card.folderRow.summary", first, (folderNames.count - 1).formatted(.number.locale(AppLanguage.locale))) : first
    }
}

/// A row that opens something, with the chevron a navigation link would have.
private struct DisclosedRow<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: 8) {
            content.frame(maxWidth: .infinity, alignment: .leading)
            Image(icon: "chevron-right")
                .font(.allo(.footnote).weight(.semibold))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .contentShape(.rect)
    }
}

struct SuggestedTagActions {
    var keep: (String) -> Void
    var remove: (String) -> Void
}

private struct TagRow: View {
    let tags: [String]
    let suggested: [String]
    let actions: SuggestedTagActions?
    let onTag: (String) -> Void

    var body: some View {
        WrappingRow {
            ForEach(tags, id: \.self) { tag in
                Button { onTag(tag) } label: {
                    Text(tag)
                        .font(.allo(.footnote).weight(.medium))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(.fill.tertiary, in: .capsule)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("native.card.searchForTag", tag))
            }
            ForEach(suggested, id: \.self, content: chip)
        }
    }

    @ViewBuilder private func chip(_ tag: String) -> some View {
        if let actions {
            Menu {
                Button(tr("native.tags.keep"), icon: "plus") { actions.keep(tag) }
                    .accessibilityIdentifier("detail.keepTag.\(tag)")
                Button(tr("native.card.searchForTag", tag), icon: "search") { onTag(tag) }
                Button(tr("common.remove"), icon: "x", role: .destructive) { actions.remove(tag) }
            } label: {
                label(tag, symbol: "plus")
            }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: tag))
            .accessibilityHint(tr("native.tags.suggested"))
            .accessibilityIdentifier("detail.suggestedTag.\(tag)")
        } else {
            Button { onTag(tag) } label: { label(tag, symbol: nil) }
                .buttonStyle(.plain)
                .accessibilityLabel(tr("native.card.searchForTag", tag))
        }
    }

    private func label(_ tag: String, symbol: String?) -> some View {
        HStack(spacing: 4) {
            Text(tag)
            if let symbol { Image(icon: symbol).imageScale(.small).accessibilityHidden(true) }
        }
        .font(.allo(.footnote).weight(.medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .overlay(Capsule().strokeBorder(.tertiary, style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
        .contentShape(.capsule)
    }
}

struct ChipRow: View {
    var colors: [String] = []

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(colors, id: \.self) { hex in
                    Circle().fill(Color(hex: hex) ?? .gray).frame(width: 22, height: 22)
                        .overlay { Circle().strokeBorder(.separator) }
                        .accessibilityLabel(hex)
                }
            }
        }
        .scrollClipDisabled()
    }
}

private struct WrappingRow: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, arrange(width: bounds.width, subviews).frames) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    private func arrange(width: CGFloat, _ subviews: Subviews) -> (frames: [CGRect], size: CGSize) {
        var frames: [CGRect] = []
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0, maxX: CGFloat = 0
        for view in subviews {
            var size = view.sizeThatFits(.unspecified)
            if size.width > width { size = view.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + lineSpacing
                lineHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            maxX = max(maxX, x + size.width)
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return (frames, CGSize(width: maxX, height: y + lineHeight))
    }
}
