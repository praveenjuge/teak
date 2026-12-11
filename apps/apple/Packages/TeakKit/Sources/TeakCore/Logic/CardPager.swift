import Foundation
import Observation

/// Infinite scroll over `GET /v1/cards`. The pages shown are one live view: each read fetches them in order,
/// every page from the cursor the one before it just gave, so a card added or removed moves the cards after it
/// along instead of being skipped or shown twice. Loading more reads one page further.
@MainActor @Observable
public final class CardPager {
    nonisolated public static let pageSize = 20

    public private(set) var cards: [CardSummary] = []
    public private(set) var isLoading = true
    public private(set) var isLoadingMore = false
    public private(set) var isDone = false
    public private(set) var error: (any Error)?
    public private(set) var isStale = false
    /// With `like:` or `mood:`: `pending` while the card is still being read, `unavailable` for a card in
    /// Trash or not found.
    public private(set) var similarity: String?
    @ObservationIgnored public var onLoad: (@MainActor (_ cards: [CardSummary], _ left: [String]) -> Void)?

    @ObservationIgnored private let backend: TeakBackend
    @ObservationIgnored private var query: QueryParams = [:]
    @ObservationIgnored private var pageCount = 1
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    /// Bumps when the query starts over, not when it reads one page further.
    @ObservationIgnored private var queryGeneration = 0
    @ObservationIgnored private var loadedIds: (generation: Int, ids: Set<String>)?
    @ObservationIgnored private var keepsCards = false

    public init(backend: TeakBackend) {
        self.backend = backend
    }

    public func load(_ query: QueryParams, force: Bool = false) {
        guard force || query != self.query || task == nil else { return }
        self.query = query
        restart()
    }

    public func refresh() async {
        restart(keepingCards: true)
        let generation = generation
        while !Task.isCancelled, generation == self.generation, isLoading || isStale && error == nil {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    public func loadMore() {
        guard task != nil, !isLoading, !isLoadingMore, !isDone, error == nil else { return }
        pageCount += 1
        isLoadingMore = true
        start()
    }

    public func retry() {
        guard error != nil else { return }
        error = nil
        if cards.isEmpty { isLoading = true } else if !isStale { isLoadingMore = true }
        start()
    }

    public func stop() {
        task?.cancel()
        task = nil
    }

    private func restart(keepingCards: Bool = false) {
        queryGeneration += 1
        pageCount = 1
        keepsCards = keepingCards && !cards.isEmpty
        if !keepsCards {
            cards = []
            isDone = false
            similarity = nil
        }
        isLoading = !keepsCards
        isStale = keepsCards
        isLoadingMore = false
        error = nil
        start()
    }

    private func start() {
        generation += 1
        let generation = generation
        task?.cancel()
        let read = Self.read(query, pages: pageCount, api: backend.api)
        task = Task { [weak self, backend] in
            do {
                for try await pages in backend.subscribe(read) {
                    guard let self, generation == self.generation else { return }
                    self.show(pages)
                }
            } catch is CancellationError {
            } catch {
                guard let self, generation == self.generation else { return }
                self.fail(error)
            }
        }
    }

    /// Reads the first `pages` pages, each from the cursor the one before it gave, as one answer.
    nonisolated static func read(_ query: QueryParams, pages: Int, api: TeakAPI)
        -> @Sendable () async throws -> (Data, @Sendable (Data) throws -> [CardPage]) {
        {
            var answers: [Data] = []
            var cursor: String?
            for _ in 0..<pages {
                var page = query
                page["limit"] = String(pageSize)
                page["cursor"] = cursor
                let request = V1.listCards(page)
                let data = try await api.raw(request)
                answers.append(data)
                cursor = try request.decode(data).nextCursor
                if cursor == nil { break }
            }
            let joined = Data("[".utf8) + Data(answers.joined(separator: Data(",".utf8))) + Data("]".utf8)
            return (joined, { try JSONDecoder().decode([V1Wire.CardsPageResponse].self, from: $0).map { CardPage($0) } })
        }
    }

    private func show(_ pages: [CardPage]) {
        var seen = Set<String>()
        cards = pages.flatMap(\.items).filter { seen.insert($0.id).inserted }
        isLoading = false
        isLoadingMore = false
        isStale = false
        keepsCards = false
        error = nil
        isDone = pages.last?.isDone ?? true
        pageCount = max(1, pages.count)
        similarity = pages.first?.similarity
        let ids = Set(cards.map(\.id))
        let left = loadedIds?.generation == queryGeneration ? loadedIds?.ids.subtracting(ids) ?? [] : []
        loadedIds = (queryGeneration, ids)
        onLoad?(cards, Array(left))
    }

    private func fail(_ failure: any Error) {
        isLoading = false
        isLoadingMore = false
        error = failure
    }
}
