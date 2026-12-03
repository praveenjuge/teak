import Foundation
import Observation

/// Infinite scroll over `ConvexFunctions.searchCardSummaries`, like Convex's
/// `usePaginatedQuery`: each page is its own live view keyed by its cursors.
/// Once the next page starts, a page reads up to that page's start
/// (`endCursor`), so a card added or removed grows or shrinks the page instead
/// of moving where the next one begins; a page that grows too big is split.
@MainActor @Observable
public final class CardPager {
    public static let pageSize = 20

    private final class Slot {
        let cursor: String?
        let endCursor: String?
        var task: Task<Void, Never>?
        var page: CardSummaryPage?
        var error: (any Error)?

        init(cursor: String?, endCursor: String? = nil, page: CardSummaryPage? = nil) {
            self.cursor = cursor
            self.endCursor = endCursor
            self.page = page
        }
    }

    public private(set) var cards: [CardSummary] = []
    public private(set) var isLoading = true
    public private(set) var isLoadingMore = false
    public private(set) var isDone = false
    public private(set) var error: (any Error)?
    public private(set) var isStale = false
    @ObservationIgnored public var onLoad: (@MainActor (_ cards: [CardSummary], _ left: [String]) -> Void)?

    @ObservationIgnored private let backend: TeakBackend
    @ObservationIgnored private var slots: [Slot] = []
    @ObservationIgnored private var args: ConvexArgs = [:]
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var loadedIds: (generation: Int, ids: Set<String>)?
    @ObservationIgnored private var kept: [CardSummary]?

    public init(backend: TeakBackend) {
        self.backend = backend
    }

    public func load(_ args: ConvexArgs, force: Bool = false) {
        guard force || args != self.args || slots.isEmpty else { return }
        self.args = args
        restart()
    }

    public func refresh() async {
        restart(keepingCards: true)
        let generation = generation
        while !Task.isCancelled, generation == self.generation, let first = slots.first, first.page == nil, first.error == nil {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    public func loadMore() {
        guard let last = slots.last, let page = last.page, !page.isDone, let cursor = page.continueCursor else { return }
        if last.endCursor == nil {
            // Pin the page where the next one starts, keeping what it shows while that read comes, so nothing blinks.
            let pinned = Slot(cursor: last.cursor, endCursor: cursor, page: page)
            last.task?.cancel()
            slots[slots.count - 1] = pinned
            start(pinned)
        }
        subscribe(Slot(cursor: cursor))
    }

    public func retry() {
        guard let index = slots.firstIndex(where: { $0.error != nil }) else { return }
        guard index > 0 else { return restart(keepingCards: !cards.isEmpty) }
        let failed = slots.remove(at: index)
        subscribe(Slot(cursor: failed.cursor, endCursor: failed.endCursor), at: index)
    }

    public func stop() {
        slots.forEach { $0.task?.cancel() }
        slots.removeAll()
    }

    private func restart(keepingCards: Bool = false) {
        generation += 1
        kept = keepingCards && !cards.isEmpty ? cards : nil
        stop()
        subscribe(Slot(cursor: nil))
    }

    private func subscribe(_ slot: Slot, at index: Int? = nil) {
        if let index { slots.insert(slot, at: index) } else { slots.append(slot) }
        publish()
        start(slot)
    }

    private func start(_ slot: Slot) {
        var options: ConvexArgs = ["numItems": .number(Self.pageSize), "cursor": slot.cursor.map(ConvexValue.string) ?? .null]
        if let end = slot.endCursor { options["endCursor"] = .string(end) }
        var query = args
        query["paginationOpts"] = .object(options)
        let generation = generation
        slot.task = Task { [weak self, backend] in
            do {
                for try await page in backend.subscribe(ConvexFunctions.searchCardSummaries, query) {
                    guard let self, generation == self.generation else { return }
                    slot.page = page.page
                    slot.error = nil
                    self.splitIfNeeded(slot, splitCursor: page.splitCursor, pageStatus: page.pageStatus)
                    self.publish()
                }
            } catch is CancellationError {
            } catch {
                guard let self, generation == self.generation else { return }
                if (error as? TeakError)?.isInvalidCursor == true {
                    self.restart()
                    return
                }
                slot.error = error
                self.publish()
            }
        }
    }

    private func splitIfNeeded(_ slot: Slot, splitCursor: String?, pageStatus: String?) {
        guard let splitCursor, let page = slot.page,
              pageStatus == "SplitRecommended" || pageStatus == "SplitRequired" || page.page.count > Self.pageSize * 2,
              let index = slots.firstIndex(where: { $0 === slot })
        else { return }
        slot.task?.cancel()
        slots.remove(at: index)
        subscribe(Slot(cursor: slot.cursor, endCursor: splitCursor), at: index)
        subscribe(Slot(cursor: splitCursor, endCursor: page.continueCursor), at: index + 1)
    }

    private func publish() {
        if let kept, let first = slots.first, first.page == nil {
            guard let failure = first.error else { return }
            cards = kept
            isLoading = false
            isLoadingMore = false
            isStale = true
            error = failure
            return
        }
        kept = nil
        isStale = false
        var seen = Set<String>()
        var merged: [CardSummary] = []
        for slot in slots {
            guard let page = slot.page else { break }
            for card in page.page where seen.insert(card.id).inserted { merged.append(card) }
        }
        cards = merged
        let first = slots.first
        isLoading = first != nil && first?.page == nil && first?.error == nil
        isLoadingMore = slots.count > 1 && slots.last?.page == nil && slots.last?.error == nil
        isDone = slots.last?.page?.isDone == true
        error = slots.lazy.compactMap(\.error).first
        guard !slots.isEmpty, slots.allSatisfy({ $0.page != nil }) else { return }
        let ids = Set(merged.map(\.id))
        let left = loadedIds?.generation == generation ? loadedIds?.ids.subtracting(ids) ?? [] : []
        loadedIds = (generation, ids)
        onLoad?(merged, Array(left))
    }
}
