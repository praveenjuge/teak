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
    /// The query for every card, newest first: what the app opens with.
    nonisolated static let wholeLibrary = LibraryQuery().searchArgs()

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
    @ObservationIgnored private let store: FirstPageStore?
    /// Whether nothing was loaded yet, so the page kept from last time can open the app.
    @ObservationIgnored private var isOpening = true
    /// The newest cards of the whole library read so far, and the data version they were read at.
    @ObservationIgnored private var newest: (version: Int, cards: [CardSummary]) = (0, [])
    @ObservationIgnored private var prefetching: Task<Void, Never>?
    /// A view being read before it's shown.
    @ObservationIgnored private var ahead: CardListReader?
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

    /// With a `store`, the first load opens with the page kept there.
    public init(backend: TeakBackend, store: FirstPageStore? = nil) {
        self.backend = backend
        self.store = store
        reader = CardListReader(query: [:], backend: backend)
    }

    public func load(_ query: QueryParams, force: Bool = false) {
        guard force || query != self.query || task == nil else { return }
        if let top = reader.top { remember(self.query, top) }
        self.query = query
        restart()
    }

    /// Reads the first page of views likely to be opened next, one after another, so opening one shows it at once.
    public func prefetch(_ queries: [QueryParams]) {
        prefetching?.cancel()
        prefetching = Task { [weak self, backend] in
            for query in queries {
                guard let self, !Task.isCancelled else { return }
                guard query != self.query, recalled(query) == nil else { continue }
                let reader = CardListReader(query: query, backend: backend)
                guard (try? await reader.read()) != nil, !Task.isCancelled, let top = reader.top else { return }
                remember(query, top)
            }
        }
    }

    /// Starts reading a view that is about to be loaded, such as a search while its last letter is typed.
    public func readAhead(_ query: QueryParams) {
        guard query != self.query, query != ahead?.query, recalled(query) == nil else { return }
        ahead?.dropAhead()
        ahead = CardListReader(query: query, backend: backend)
        ahead?.readAhead()
    }

    private func remember(_ query: QueryParams, _ top: CardListReader.Held) {
        recent.removeAll { $0.query == query }
        recent = (recent + [(query, top)]).suffix(Self.recentViews)
    }

    /// The view's first page from earlier, unless a write since then may have changed it.
    private func recalled(_ query: QueryParams) -> CardListReader.Held? {
        recent.last { $0.query == query }.flatMap { $0.top.version == backend.dataVersion ? $0.top : nil }
    }

    /// What a view can open with while it's read: its page from earlier, the page kept from the last launch, or
    /// for some types or Favorites, the matching cards among the newest.
    private func known() -> CardListReader.Held? {
        defer { isOpening = false }
        if let earlier = recalled(query) { return earlier }
        let page: CardPage
        if query == Self.wholeLibrary {
            guard isOpening, let owner = backend.session.resumedUser?.id, let data = store?.page(of: owner),
                  let kept = try? V1.listCards(query).decode(data) else { return nil }
            page = kept
        } else {
            let types = query[all: "type"]
            let favorites = query["favorited"] == "true"
            var plain = query
            plain["favorited"] = nil
            plain[all: "type"] = []
            guard plain == Self.wholeLibrary, newest.version == backend.dataVersion else { return nil }
            // The cursor only says there may be more: the view is read from its top before it's added to.
            page = CardPage(items: newest.cards.filter { card in
                (types.isEmpty || types.contains(card.type.rawValue)) && (!favorites || card.favorited)
            }, nextCursor: "unread")
        }
        guard !page.items.isEmpty else { return nil }
        var listing = CardListing()
        listing.append(page, working: false)
        return CardListReader.Held(version: backend.dataVersion, liveVersion: backend.liveVersion,
                                   loaded: page.items.count, listing: listing)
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
        newest = (0, [])
        prefetching?.cancel()
        ahead?.dropAhead()
        ahead = nil
        reader = CardListReader(query: query, backend: backend, store: store)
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
            reader = CardListReader(query: query, backend: backend, store: store)
            isLoading = false
            isLoadingMore = false
            isStale = true
            error = nil
            return start()
        }
        queryGeneration += 1
        clear()
        defer { ahead = nil }
        if let ahead, !keepingCards, ahead.query == query {
            reader = ahead
            return start()
        }
        ahead?.dropAhead()
        let known = keepingCards ? nil : known()
        reader = CardListReader(query: query, backend: backend, store: store, held: known)
        if let known {
            show(known.listing)
            isChecking = true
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
        if query == Self.wholeLibrary { newest = (backend.dataVersion, listing.cards) }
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
        // Offline, say, with the page kept from last time on screen.
        if isChecking { isStale = true }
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
        /// A read that started before the view was shown, for its first read to take.
        var ahead: (version: Int, read: Task<LiveRead<CardListing.Shown, CardListing>, any Error>)?
    }

    let query: QueryParams
    private let backend: TeakBackend
    private let store: FirstPageStore?
    private let state: OSAllocatedUnfairLock<State>

    /// With a `store`, keeps the whole library's first page there.
    init(query: QueryParams, backend: TeakBackend, store: FirstPageStore? = nil, held: Held? = nil) {
        self.query = query
        self.backend = backend
        self.store = query == CardPager.wholeLibrary ? store : nil
        state = OSAllocatedUnfairLock(initialState: State(held: held, top: held))
    }

    /// The start of the list, as last read.
    var top: Held? { state.withLock { $0.top } }

    /// The next read brings one more page.
    func askForMore() { state.withLock { $0.wantsMore = true } }

    func readAhead() {
        let read = Task { try await fetch() }
        state.withLock { $0.ahead = (backend.dataVersion, read) }
    }

    func dropAhead() { state.withLock { $0.ahead.take() }?.read.cancel() }

    func read() async throws -> LiveRead<CardListing.Shown, CardListing> {
        guard let ahead = state.withLock({ $0.ahead.take() }), ahead.version == backend.dataVersion else {
            return try await fetch()
        }
        return try await withTaskCancellationHandler { try await ahead.read.value } onCancel: { ahead.read.cancel() }
    }

    private func fetch() async throws -> LiveRead<CardListing.Shown, CardListing> {
        let version = backend.dataVersion
        let liveVersion = backend.liveVersion
        let storeGeneration = store?.generation
        let owner = store == nil ? nil : await backend.session.user?.id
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
            let limit = min(CardIndex.maxPageSize, wanted - loaded)
            page["limit"] = String(limit)
            page["cursor"] = listing.nextCursor
            let request = V1.listCards(page)
            let data = try await backend.api.raw(request)
            let answer = try request.decode(data)
            listing.append(answer, working: WorkInProgress.holds(data))
            loaded += answer.items.count
            if !continues, top == nil {
                top = Held(version: version, liveVersion: liveVersion, loaded: loaded, listing: listing)
                // Only a short page: a long list read again would make the next launch read as much.
                if let store, let storeGeneration, let owner, limit <= 2 * CardPager.pageSize {
                    store.save(data, of: owner, since: storeGeneration)
                }
            }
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
