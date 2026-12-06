import Foundation

public struct Folder: Decodable, Sendable, Identifiable, Hashable {
    public enum Kind: String, Decodable, Sendable { case manual, smart }

    public let id: String
    public var name: String
    public var color: String?
    public var kind: Kind
    public var query: String?
    /// Cards in a manual folder outside Archive and Trash; 0 for a smart folder, whose cards are found when listed.
    public var activeCardCount: Double

    enum CodingKeys: String, CodingKey { case id, name, color, kind, query, activeCardCount = "cardCount" }

    public init(id: String, name: String, color: String? = nil, kind: Kind = .manual, query: String? = nil,
                activeCardCount: Double = 0) {
        self.id = id
        self.name = name
        self.color = color
        self.kind = kind
        self.query = query
        self.activeCardCount = activeCardCount
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        color = try c.decodeIfPresent(String.self, forKey: .color)
        kind = try c.decode(Kind.self, forKey: .kind)
        query = try c.decodeIfPresent(String.self, forKey: .query)
        activeCardCount = try c.decodeIfPresent(Double.self, forKey: .activeCardCount) ?? 0
    }

    public var isSmart: Bool { kind == .smart }
    public var symbol: String { isSmart ? "folder.badge.gearshape" : "folder" }
}

/// `POST /v1/cards/bulk`: the cards each item changed, and the ones that failed.
public struct BulkUpdateResult: Decodable, Sendable {
    public let updatedIds: [String]
    public let failedIds: [String]

    struct Item: Decodable { let status: String; let cardId: String? }
    enum CodingKeys: String, CodingKey { case results, failedIds }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        updatedIds = try c.decode([Item].self, forKey: .results).compactMap { $0.status == "success" ? $0.cardId : nil }
        failedIds = try c.decode([String].self, forKey: .failedIds)
    }
}

public struct FolderMembershipResult: Decodable, Sendable {
    public let updatedIds: [String]
    public let failedIds: [String]
    public let folderLimitIds: [String]
}

/// `GET /v1/trash/count`, and what `DELETE /v1/trash` deletes: the cards in Trash. `more` means
/// Trash holds more than `count`, so the count reads "this many or more".
public struct TrashCount: Decodable, Sendable, Equatable {
    public let count: Double
    public let more: Bool

    public init(count: Double, more: Bool) {
        self.count = count
        self.more = more
    }
}

public struct CardLinkTarget: Decodable, Sendable, Hashable {
    public let id: String
    public let missing: Bool
    public let title: String?
    public let type: CardType?
}

public struct LinkedCard: Decodable, Sendable, Hashable, Identifiable {
    public let id: String
    public let title: String
    public let type: CardType

    enum CodingKeys: String, CodingKey { case id, title, type }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        type = try c.decode(CardType.self, forKey: .type)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? type.label
    }
}

public struct CardBacklinks: Decodable, Sendable, Hashable {
    public let backlinks: [LinkedCard]
    public let hasMore: Bool

    enum CodingKeys: String, CodingKey { case backlinks = "items", hasMore }
}

public struct TagSummary: Decodable, Sendable, Hashable {
    public struct Item: Decodable, Sendable, Hashable, Identifiable {
        public let name: String
        public let count: Double
        public var id: String { name }

        public init(name: String, count: Double) {
            self.name = name
            self.count = count
        }
    }

    public let items: [Item]
    public let isComplete: Bool
    public let computedAt: Double?
}

public struct TagOperation: Decodable, Sendable, Hashable, Identifiable {
    public let id: String
    public let kind: TagOperations.Kind
    public let from: String
    public let to: String?
    public let status: String
    public let total: Double
    public let processed: Double
    public let changed: Double
    public let error: String?


    public var isRunning: Bool { status == "running" }
    public var isFailed: Bool { status == "failed" }
}
