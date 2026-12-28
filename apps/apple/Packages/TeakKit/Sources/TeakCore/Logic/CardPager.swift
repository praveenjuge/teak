import Foundation
import Observation
import os

@MainActor @Observable
public final class CardPager {
    /// The first page: about what fills a window, so the first cards come soon.
    nonisolated public static let pageSize = 20
    /// Each page after it: enough that a fast scroll doesn't reach the end before the next one is in.
    nonisolated public static let nextPageSize = 60
    /// How many of the last cards ask for the next page when they appear.
    nonisolated public static let prefetchDistance = 40
    /// How many earlier views (a folder, a sort, a search) come back at once instead of loading again.
    nonisolated static let recentViews = 8

    public private(set) var cards: [CardSummary] = []
    public private(set) var isLoading = true
    public private(set) var isLoadingMore = false
    public private(set) var isDone = false
    public private(set) var error: (any Error)?
    public private(set) var isStale = false
    /// With `like:` or `mood:`: `pending` while the card is still being read, `unavailable` for a card in
    /// Trash or not found.
    public private(set) var similarity: String?
    /// When no card holds the search's words: the search with its spelling corrected.
    public private(set) var didYouMean: String?
    /// Changes when the pager shows another query's cards, not when it reads the same ones again.
    public private(set) var queryGeneration = 0
    @ObservationIgnored public var onLoad: (@MainActor (_ cards: [CardSummary], _ left: [String]) -> Void)?

    @ObservationIgnored private let backend: TeakBackend
    @ObservationIgnored private var query: QueryParams = [:]
    @ObservationIgnored private var reader: CardListReader
    /// The first page of the last views, latest last.
    @ObservationIgnored private var recent: [(query: QueryParams, top: CardListReader.Held)] = []
    /// Whether the cards shown are an earlier view's, being read again.
    @ObservationIgnored private var isChecking = false
    @ObservationIgnored private var wantsMoreOnceChecked = false
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var loadedIds: Set<String>?

    public init(backend: TeakBackend) {
        self.backend = backend
        reader = CardListReader(query: [:], backend: backend)
    }

    public func load(_ query: QueryParams, force: Bool = false) {
        guard force || query != self.query || task == nil else { return }
        if let top = reader.top {
            recent.removeAll { $0.query == self.query }
            recent = (recent + [(self.query, top)]).suffix(Self.recentViews)
        }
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
        guard !isChecking else { return wantsMoreOnceChecked = true }
        isLoadingMore = true
        reader.askForMore()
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

    /// Forgets every card, for when someone else signs in.
    public func reset() {
        stop()
        generation += 1
        queryGeneration += 1
        recent = []
        reader = CardListReader(query: query, backend: backend)
        loadedIds = nil
        clear()
    }

    private func clear() {
        cards = []
        isLoading = true
        isLoadingMore = false
        isDone = false
        isStale = false
        similarity = nil
        didYouMean = nil
        error = nil
        isChecking = false
        wantsMoreOnceChecked = false
    }

    private func restart(keepingCards: Bool = false) {
        loadedIds = nil
        guard !keepingCards || cards.isEmpty else {
            reader = CardListReader(query: query, backend: backend)
            isLoading = false
            isLoadingMore = false
            isStale = true
            error = nil
            return start()
        }
        queryGeneration += 1
        clear()
        let known = keepingCards ? nil : recent.last { $0.query == query }?.top
        if let known, known.version == backend.dataVersion {
            reader = CardListReader(query: query, backend: backend, held: known)
            show(known.listing)
            isChecking = true
        } else {
            reader = CardListReader(query: query, backend: backend)
        }
        start()
    }

    private func start() {
        generation += 1
        let generation = generation
        task?.cancel()
        task = Task { [weak self, backend, reader] in
            do {
                for try await listing in backend.subscribe(to: .cards(reader.query), { _ in try await reader.read() }) {
                    guard let self, generation == self.generation else { return }
                    self.isChecking = false
                    self.show(listing)
                    if self.wantsMoreOnceChecked {
                        self.wantsMoreOnceChecked = false
                        self.loadMore()
                    }
                }
            } catch is CancellationError {
            } catch {
                guard let self, generation == self.generation else { return }
                self.fail(error)
            }
        }
    }

    private func show(_ listing: CardListing) {
        if cards != listing.cards { cards = listing.cards }
        isLoading = false
        isLoadingMore = false
        isStale = false
        error = nil
        isDone = listing.isDone
        similarity = listing.similarity
        didYouMean = listing.didYouMean
        let left = loadedIds?.subtracting(listing.ids) ?? []
        loadedIds = listing.ids
        onLoad?(cards, Array(left))
    }

    private func fail(_ failure: any Error) {
        isLoading = false
        isLoadingMore = false
        isChecking = false
        wantsMoreOnceChecked = false
        error = failure
    }
}

/// The cards a query has listed so far, each once.
struct CardListing: Sendable {
    private(set) var cards: [CardSummary] = []
    private(set) var ids: Set<String> = []
    private(set) var nextCursor: String?
    private(set) var similarity: String?
    private(set) var didYouMean: String?
    /// Whether any of the cards is still being processed.
    private(set) var working = false

    var isDone: Bool { nextCursor == nil }

    mutating func append(_ page: CardPage, working: Bool) {
        if nextCursor == nil { (similarity, didYouMean) = (page.similarity, page.didYouMean) }
        for card in page.items where ids.insert(card.id).inserted { cards.append(card) }
        nextCursor = page.nextCursor
        self.working = self.working || working
    }

    /// What a view shows of it.
    struct Shown: Equatable, Sendable {
        let cards: [CardSummary]
        let isDone: Bool
        let similarity: String?
        let didYouMean: String?
    }

    var shown: Shown { Shown(cards: cards, isDone: isDone, similarity: similarity, didYouMean: didYouMean) }
}

/// Reads one query's cards. Asked for more, it reads the next page and adds it to those it holds; otherwise, or
/// once live views were told to read again, it reads the list from the top, in as few pages as the API allows, so
/// a card added or removed anywhere moves the rest along.
final class CardListReader: Sendable {
    struct Held: Sendable {
        let version: Int
        let liveVersion: Int
        /// How many cards the pages listed, repeats included.
        let loaded: Int
        let listing: CardListing
    }

    private struct State {
        var held: Held?
        /// The list as its first page left it, for coming back to this view.
        var top: Held?
        var wantsMore = false
    }

    let query: QueryParams
    private let backend: TeakBackend
    private let state: OSAllocatedUnfairLock<State>

    init(query: QueryParams, backend: TeakBackend, held: Held? = nil) {
        self.query = query
        self.backend = backend
        state = OSAllocatedUnfairLock(initialState: State(held: held, top: held))
    }

    /// The start of the list, as last read.
    var top: Held? { state.withLock { $0.top } }

    /// The next read brings one more page.
    func askForMore() { state.withLock { $0.wantsMore = true } }

    func read() async throws -> LiveRead<CardListing.Shown, CardListing> {
        let version = backend.dataVersion
        let liveVersion = backend.liveVersion
        let (held, wantsMore) = state.withLock { ($0.held, $0.wantsMore) }
        let continues = held.map { 
            wantsMore && $0.version == version && $0.liveVersion == liveVersion && !$0.listing.isDone
        } ?? false
        var listing = continues ? held?.listing ?? CardListing() : CardListing()
        var loaded = continues ? held?.loaded ?? 0 : 0
        // A list that was read to its end has room for cards added since, or its last ones would drop out.
        let room = held?.listing.isDone == true ? CardPager.pageSize : 0
        let wanted = max((held?.loaded ?? 0) + room, CardPager.pageSize) + (wantsMore ? CardPager.nextPageSize : 0)
        var top: Held?
        repeat {
            var page = query
            page["limit"] = String(min(CardIndex.maxPageSize, wanted - loaded))
            page["cursor"] = listing.nextCursor
            let request = V1.listCards(page)
            let data = try await backend.api.raw(request)
            let answer = try request.decode(data)
            listing.append(answer, working: WorkInProgress.holds(data))
            loaded += answer.items.count
            if !continues, top == nil { top = Held(version: version, liveVersion: liveVersion, loaded: loaded, listing: listing) }
        } while held != nil && !continues && loaded < wanted && !listing.isDone
        try Task.checkCancellation()
        state.withLock { [listing, loaded, top] state in
            state.held = Held(version: version, liveVersion: liveVersion, loaded: loaded, listing: listing)
            if let top { state.top = top }
            state.wantsMore = false
        }
        return LiveRead(key: listing.shown, working: listing.working) { [listing] in listing }
    }
}
