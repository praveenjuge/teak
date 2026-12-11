import Foundation

public struct Folder: Sendable, Identifiable, Hashable {
    public enum Kind: String, Sendable { case manual, smart }

    public let id: String
    public var name: String
    public var color: String?
    public var kind: Kind
    public var query: String?
    /// Cards in a manual folder outside Archive and Trash; 0 for a smart folder, whose cards are found when listed.
    public var activeCardCount: Double

    public init(id: String, name: String, color: String? = nil, kind: Kind = .manual, query: String? = nil,
                activeCardCount: Double = 0) {
        self.id = id
        self.name = name
        self.color = color
        self.kind = kind
        self.query = query
        self.activeCardCount = activeCardCount
    }

    public var isSmart: Bool { kind == .smart }
    public var symbol: String { isSmart ? "folder.badge.gearshape" : "folder" }
}

/// `POST /v1/cards/bulk`: the cards each item changed, and the ones that failed.
public struct BulkUpdateResult: Sendable {
    public let updatedIds: [String]
    public let failedIds: [String]
}

public struct FolderMembershipResult: Sendable {
    public let updatedIds: [String]
    public let failedIds: [String]
    public let folderLimitIds: [String]
}

/// `GET /v1/trash/count`, and what `DELETE /v1/trash` deletes: the cards in Trash. `more` means
/// Trash holds more than `count`, so the count reads "this many or more".
public struct TrashCount: Sendable, Equatable {
    public let count: Double
    public let more: Bool

    public init(count: Double, more: Bool) {
        self.count = count
        self.more = more
    }
}

public struct CardLinkTarget: Sendable, Hashable {
    public let id: String
    public let missing: Bool
    public let title: String?
    public let type: CardType?
}

public struct LinkedCard: Sendable, Hashable, Identifiable {
    public let id: String
    public let title: String
    public let type: CardType

}

public struct CardBacklinks: Sendable, Hashable {
    public let backlinks: [LinkedCard]
    public let hasMore: Bool
}

public struct TagSummary: Sendable, Hashable {
    public struct Item: Sendable, Hashable, Identifiable {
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

public struct TagOperation: Sendable, Hashable, Identifiable {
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
