import Foundation

public enum CardGrid {
    public static let gap = 12.0
    public static let edge = 16.0
    public static let tileRadius = 16.0
    public static let waveformBarCount = 45
    private static let linkFallbackRatio = 1.91
    private static let mediaFallbackRatio = 4.0 / 3.0
    private static let documentFallbackRatio = 3.0 / 4.0
    private static let footerHeight = 44.0
    private static let highlightMatchHeight = 44.0

    public static func columnCount(width: Double) -> Int {
        switch width {
        case 1300...: 5
        case 1000...: 4
        case 700...: 3
        default: 2
        }
    }

    public static func columnWidth(width: Double, columns: Int) -> Double {
        ((width - edge * 2 - gap * Double(columns - 1)) / Double(max(1, columns))).rounded(.down)
    }

    /// Columns kept clear of a fold that runs down the grid, such as iPhone
    /// Duo's hinge when it's partly open.
    public struct FoldedColumns: Equatable, Sendable {
        /// Columns before the fold and after it.
        public let leading: Int, trailing: Int
        public let columnWidth: Double
        /// From the grid's leading edge to its first column.
        public let leadingInset: Double
        /// From the last column before the fold to the first one after it.
        public let foldSpacing: Double

        public var columns: Int { leading + trailing }
    }

    /// Lays columns out on each side of a fold from `foldMinX` to `foldMaxX`,
    /// all the same width, with an edge's margin on both sides of the fold.
    /// The narrower side sets the width and the wider one fits as many as it
    /// can; a side too narrow for a column stays empty.
    public static func foldedColumns(width: Double, foldMinX: Double, foldMaxX: Double) -> FoldedColumns? {
        let sides = [foldMinX, width - foldMaxX].map { $0 - edge * 2 >= 120 ? $0 : 0 }
        guard let narrowest = sides.filter({ $0 > 0 }).min() else { return nil }
        let columnWidth = CardGrid.columnWidth(width: narrowest, columns: narrowest < 360 ? 1 : columnCount(width: narrowest))
        let counts = sides.map { side in side > 0 ? max(1, Int((side - edge * 2 + gap) / (columnWidth + gap))) : 0 }
        let leadingWidth = Double(counts[0]) * columnWidth + gap * Double(max(0, counts[0] - 1))
        return FoldedColumns(leading: counts[0], trailing: counts[1], columnWidth: columnWidth,
                             leadingInset: counts[0] > 0 ? foldMinX - edge - leadingWidth : foldMaxX + edge,
                             foldSpacing: foldMaxX - foldMinX + edge * 2)
    }

    public static func tileImageURL(_ card: CardSummary) -> String? {
        switch card.type {
        case .link: card.linkPreviewImageUrl ?? card.screenshotUrl
        case .image: card.compactUrl ?? card.thumbnailUrl
        case .video, .document: card.thumbnailUrl ?? card.compactUrl
        default: nil
        }
    }

    public static func tileImageRatio(_ card: CardSummary) -> Double {
        if let ratio = card.aspectRatio, ratio > 0 { return min(max(ratio, 0.5), 2.5) }
        switch card.type {
        case .link: return linkFallbackRatio
        case .document: return documentFallbackRatio
        default: return mediaFallbackRatio
        }
    }

    public static func estimatedHeight(_ card: CardSummary, columnWidth: Double) -> Double {
        let media = tileImageURL(card) != nil ? columnWidth / tileImageRatio(card) : 0
        switch card.type {
        case .image, .video: return media > 0 ? media : columnWidth / mediaFallbackRatio
        case .link, .document:
            return media + footerHeight + (media > 0 ? 0 : 8) + (card.highlightMatch == nil ? 0 : highlightMatchHeight)
        case .palette, .audio: return 56
        case .quote: return 84
        case .text: return 72
        }
    }

    public static func distribute<T>(_ items: [T], columns: Int, gap: Double = gap, reservedTopHeights: [Double] = [],
                                      estimate: (T) -> Double) -> [[T]] {
        let count = max(1, columns)
        var result = Array(repeating: [T](), count: count)
        var heights = (0..<count).map { $0 < reservedTopHeights.count ? reservedTopHeights[$0] : 0 }
        for item in items {
            var shortest = 0
            for index in 1..<count where heights[index] < heights[shortest] { shortest = index }
            result[shortest].append(item)
            heights[shortest] += estimate(item) + gap
        }
        return result
    }

    /// The web's 32-bit string hash waveform, so a recording looks the same everywhere.
    /// Fractions of the available height between 0.2 and 0.8.
    public static func waveformHeights(seed: String) -> [Double] {
        (0..<waveformBarCount).map { index in
            var hash = Int32(index)
            for unit in seed.utf16 {
                hash = (hash &<< 5) &- hash &+ Int32(unit)
            }
            return abs(sin(Double(hash))) * 0.6 + 0.2
        }
    }
}

public enum CardFieldChange: Hashable, Sendable {
    case content(String)
    case notes(String?)
    case tags([String])
    case removeAiTag(String)
    case metadataTitle(String)
    case url(String)
    case addColor(String)
    case removeColor(String)
    case moveToTrash
    case restore

    /// The `/v1` call that makes the change.
    public func request(cardId: String) -> APIRequest<NoContent> {
        switch self {
        case let .content(value): V1.updateCard(cardId, V1Wire.UpdateCardRequest(content: value))
        case let .notes(value): V1.updateCard(cardId, V1Wire.UpdateCardRequest(notes: V1Wire.Clearable(value)))
        case let .tags(value): V1.updateCard(cardId, V1Wire.UpdateCardRequest(tags: value))
        case let .removeAiTag(tag): V1.updateCard(cardId, V1Wire.UpdateCardRequest(removeAiTags: [tag]))
        case let .metadataTitle(value): V1.updateCard(cardId, V1Wire.UpdateCardRequest(metadataTitle: .value(value)))
        case let .url(value): V1.updateCard(cardId, V1Wire.UpdateCardRequest(url: value))
        case let .addColor(hex): V1.updateCard(cardId, V1Wire.UpdateCardRequest(addColors: [hex]))
        case let .removeColor(hex): V1.updateCard(cardId, V1Wire.UpdateCardRequest(removeColors: [hex]))
        case .moveToTrash: V1.deleteCard(cardId)
        case .restore: V1.restoreCard(cardId)
        }
    }
}

public enum LinkEdit {
    public static var invalidMessage: String { tr("native.card.editLink.invalid") }

    public static func validationError(_ input: String) -> String? {
        let link = /(?i)https?:\/\/([^\/?#\s@]+@)?[^\/?#\s:@]+(:\d*)?([\/?#]\S*)?/
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.wholeMatch(of: link) == nil ? invalidMessage : nil
    }

    public static func change(_ input: String, current: String?) -> CardFieldChange? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard validationError(trimmed) == nil, trimmed != current else { return nil }
        return .url(trimmed)
    }
}

public enum EmptyTrash {
    public static func message(count: Int, more: Bool) -> String {
        more ? tr("native.trash.emptyMessageMore", count: count) : tr("native.trash.emptyMessage", count: count)
    }

    public static func done(_ trash: TrashCount) -> String {
        let count = Int(trash.count)
        if count <= 0 { return tr("native.trash.alreadyEmpty") }
        return trash.more ? tr("native.trash.emptyingMore", count: count) : tr("native.trash.emptying", count: count)
    }

    public static func failure(_ error: any Error) -> String {
        guard let error = error as? TeakError else { return tr("native.trash.emptyFailed") }
        return error.code == TeakError.rateLimited ? tr("native.trash.rateLimited") : error.message
    }
}

public struct CardEditDraft: Hashable, Sendable {
    public var editableContent: String?
    public var notes: String
    public var tags: [String]
    public var aiTags: [String]

    public init(editableContent: String?, notes: String, tags: [String], aiTags: [String]) {
        self.editableContent = editableContent
        self.notes = notes
        self.tags = tags
        self.aiTags = aiTags
    }
}

public enum CardEdit {
    /// Trimmed, lowercased and without leading `#`s, as the server keeps a
    /// new tag (`typedTagName` in packages/shared/cards/tags.ts).
    public static func normalizeTag(_ value: String) -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return String(trimmed.drop(while: { $0 == "#" || $0.isWhitespace }))
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
    }

    public static func adding(_ input: String, to tags: [String]) -> [String] {
        var result = tags
        for part in input.split(separator: ",") {
            let tag = normalizeTag(String(part))
            if !tag.isEmpty, !result.contains(tag) { result.append(tag) }
        }
        return result
    }

    /// A card's whole tag list as an edit sends it: trimmed and unique by key,
    /// each in its own case and with its `#`, so a saved `#Secret` stays
    /// itself. The server drops leading `#`s from the tags that are new.
    public static func listedTags(_ tags: [String]) -> [String] {
        var result: [String] = []
        var seen = Set<String>()
        for part in tags.joined(separator: ",").split(separator: ",") {
            let tag = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if !tag.isEmpty, seen.insert(tag.lowercased()).inserted { result.append(tag) }
        }
        return result
    }

    public static func canEditContent(_ type: CardType) -> Bool { type == .text || type == .quote }

    public static func draft(for card: Card) -> CardEditDraft {
        CardEditDraft(editableContent: canEditContent(card.type) ? card.content : nil,
                      notes: card.notes ?? "", tags: card.tags ?? [], aiTags: card.aiTags ?? [])
    }

    /// The draft once `card` replaces `previous`: a field the person hasn't touched takes the new value, and Teak's
    /// tags that arrived since join it, so saving doesn't undo an edit made elsewhere or remove tags they never saw.
    public static func rebased(_ draft: CardEditDraft, previous: Card, card: Card) -> CardEditDraft {
        let base = self.draft(for: previous)
        let latest = self.draft(for: card)
        var rebased = draft
        if draft.editableContent == base.editableContent { rebased.editableContent = latest.editableContent }
        if draft.notes == base.notes { rebased.notes = latest.notes }
        if draft.tags == base.tags { rebased.tags = latest.tags }
        let known = Set(previous.aiTags ?? [])
        rebased.aiTags += (card.aiTags ?? []).filter { !known.contains($0) && !draft.aiTags.contains($0) }
        return rebased
    }

    public static func changes(from card: Card, to draft: CardEditDraft) -> [CardFieldChange] {
        var changes: [CardFieldChange] = []
        if let content = draft.editableContent, content != card.content { changes.append(.content(content)) }
        let notes = draft.notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if notes != (card.notes ?? "").trimmingCharacters(in: .whitespacesAndNewlines) {
            changes.append(.notes(notes.isEmpty ? nil : notes))
        }
        if draft.tags != (card.tags ?? []) { changes.append(.tags(draft.tags)) }
        for tag in card.aiTags ?? [] where !draft.aiTags.contains(tag) { changes.append(.removeAiTag(tag)) }
        return changes
    }

    public static func suggestedTags(_ card: Card) -> [String] {
        let own = Set((card.tags ?? []).map(SearchQualifiers.tagKey))
        return (card.aiTags ?? []).filter { tag in
            let key = SearchQualifiers.tagKey(tag)
            return !key.isEmpty && !own.contains(key)
        }
    }

    public static func keeping(_ aiTag: String, tags: [String]) -> CardFieldChange? {
        let key = SearchQualifiers.tagKey(aiTag)
        guard !key.isEmpty, !tags.contains(where: { SearchQualifiers.tagKey($0) == key }) else { return nil }
        return .tags(tags + [aiTag])
    }

    public static func titleChange(_ input: String, current: String) -> CardFieldChange? {
        let title = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title != current.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return .metadataTitle(title)
    }

    public static func validationError(for card: Card, draft: CardEditDraft) -> String? {
        if card.type == .quote, (draft.editableContent ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return tr("native.card.edit.quoteEmpty")
        }
        return nil
    }
}
