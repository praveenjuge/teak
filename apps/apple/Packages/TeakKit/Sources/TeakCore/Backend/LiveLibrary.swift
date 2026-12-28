import Foundation

/// What the account's vault says right after writes commit, from this device or anywhere else (`LibraryChange`
/// in packages/api/src/live.ts).
struct LibraryChange: Codable, Equatable, Sendable {
    var cardIds: [String] = []
    /// Other tables written, by name.
    var tables: [String] = []
    /// Anything may have changed: the first change of every connection.
    var resync = false
    /// The changed cards as `getCard` answers them, those that fit: a card left out is to be read.
    var cards: [JSONValue] = []

    init(cardIds: [String] = [], tables: [String] = [], resync: Bool = false, cards: [JSONValue] = []) {
        self.cardIds = cardIds
        self.tables = tables
        self.resync = resync
        self.cards = cards
    }

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        cardIds = try values.decodeIfPresent([String].self, forKey: .cardIds) ?? []
        tables = try values.decodeIfPresent([String].self, forKey: .tables) ?? []
        resync = try values.decodeIfPresent(Bool.self, forKey: .resync) ?? false
        cards = try values.decodeIfPresent([JSONValue].self, forKey: .cards) ?? []
    }
}

/// What a live view shows, by the request it reads: which changes make it read again. Android's `LiveScope`
/// does the same; packages/shared/__tests__/fixtures/liveChanges.json checks both.
struct LiveScope: Sendable {
    /// Tables no view in this app shows.
    private static let notShown: Set<String> = [
        "export_jobs", "folder_rule_runs", "highlights", "import_jobs", "link_paste_jobs",
    ]
    /// The names after `v1/cards/` that aren't a card's id.
    private static let cardCollections: Set<String> = ["hidden", "link-suggestions", "link-targets"]

    private let parts: [String]
    private let query: QueryParams

    init(path: String, query: QueryParams = [:]) {
        parts = path.split(separator: "/").dropFirst().map(String.init)
        self.query = query
    }

    static func cards(_ query: QueryParams) -> LiveScope { LiveScope(path: "v1/cards", query: query) }

    private var root: String { parts.first ?? "" }
    private var isCardList: Bool { parts == ["cards"] }
    private var cardId: String? {
        guard root == "cards", parts.count > 1, !Self.cardCollections.contains(parts[1]) else { return nil }
        return parts[1]
    }

    /// The least time between two reads that changes cause: a card being processed changes several times a
    /// second, and counts matter less than cards.
    var pace: Duration { root == "cards" ? .seconds(1) : .seconds(3) }

    func shows(_ change: LibraryChange) -> Bool {
        if root == "auth" { return false }
        return change.resync || change.tables.contains(where: shows(table:)) || shows(cards: change.cardIds)
    }

    /// Whether the view shows one whole card, as `getCard` answers it.
    var isOneCard: Bool { cardId != nil && parts.count == 2 }

    /// The answer to the view's read that `change` already brings.
    func answer(in change: LibraryChange) -> JSONValue? {
        guard isOneCard, let cardId else { return nil }
        return change.cards.first {
            if case .object(let card) = $0 { card["id"] == .string(cardId) } else { false }
        }
    }

    private func shows(table: String) -> Bool {
        switch table {
        case "card_links": parts.last == "backlinks" || parts.last == "link-targets"
        case "card_opens": isCardList && query["sort"] == "opened"
        case "folder_cards": root == "folders" || isCardList || (cardId != nil && parts.count == 2)
        case "folders": root == "folders" || isCardList
        case "tag_operations": root == "tags"
        default: !Self.notShown.contains(table)
        }
    }

    private func shows(cards ids: [String]) -> Bool {
        if let cardId { return ids.contains(cardId) }
        if parts == ["cards", "link-targets"] { return !Set(query[all: "id"]).isDisjoint(with: ids) }
        return !ids.isEmpty
    }
}

/// An open WebSocket.
protocol LiveConnection: Sendable {
    func send(_ text: String) async throws
    func receive() async throws -> String
    func close()
}

/// Opens the library's WebSocket, offering `protocols`.
typealias LiveConnector = @Sendable (_ url: URL, _ protocols: [String]) -> any LiveConnection

final class URLSessionLiveConnection: LiveConnection {
    private static let session = URLSession(configuration: .ephemeral)
    private let task: URLSessionWebSocketTask

    init(url: URL, protocols: [String]) {
        task = Self.session.webSocketTask(with: url, protocols: protocols)
        task.resume()
    }

    func send(_ text: String) async throws { try await task.send(.string(text)) }

    func receive() async throws -> String {
        switch try await task.receive() {
        case .string(let text): text
        case .data(let data): String(decoding: data, as: UTF8.self)
        @unknown default: ""
        }
    }

    func close() { task.cancel(with: .goingAway, reason: nil) }
}

/// One connection to the account's vault at `/app/live`, which speaks effect/rpc's JSON frames.
struct LiveLibrary: Sendable {
    /// The vault's runtime answers this exact text without waking the vault.
    static let ping = #"{"_tag":"Ping"}"#
    private static let watch = #"{"_tag":"Request","id":"1","tag":"WatchLibrary","payload":{"cards":true},"headers":[]}"#

    let apiURL: URL
    var pingEvery: Duration = .seconds(25)
    var connect: LiveConnector = { URLSessionLiveConnection(url: $0, protocols: $1) }

    private struct Frame: Decodable {
        let _tag: String
        let values: [LibraryChange]?
    }

    var url: URL {
        var components = URLComponents(url: apiURL.appending(path: "app/live"), resolvingAgainstBaseURL: false)
        components?.scheme = apiURL.scheme == "http" ? "ws" : "wss"
        return components?.url ?? apiURL
    }

    /// Passes on each change until the connection ends, goes quiet or the task is cancelled.
    func follow(token: String, onChange: @escaping @Sendable (LibraryChange) -> Void) async {
        let connection = connect(url, ["teak-live", "teak-auth.\(token)"])
        let heard = HeardSinceLastPing()
        await withTaskCancellationHandler {
            await withTaskGroup(of: Void.self) { group in
                group.addTask {
                    guard (try? await connection.send(Self.watch)) != nil else { return }
                    while !Task.isCancelled, let text = try? await connection.receive() {
                        await heard.mark()
                        guard let frame = try? JSONDecoder().decode(Frame.self, from: Data(text.utf8)) else { continue }
                        if frame._tag == "Exit" { return }
                        for change in frame.values ?? [] { onChange(change) }
                    }
                }
                group.addTask {
                    repeat {
                        guard (try? await connection.send(Self.ping)) != nil else { return }
                        try? await Task.sleep(for: pingEvery)
                    } while await heard.take() && !Task.isCancelled
                }
                await group.next()
                connection.close()
                group.cancelAll()
            }
        } onCancel: {
            connection.close()
        }
    }
}

private actor HeardSinceLastPing {
    private var heard = false

    func mark() { heard = true }

    func take() -> Bool {
        defer { heard = false }
        return heard
    }
}
