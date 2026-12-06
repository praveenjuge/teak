import Foundation
import Testing
@testable import TeakCore

/// A paged card list that reads like the backend's paged search: a cursor is the last card a page read, and a page stops
/// at `endCursor` when one is given, or after `numItems` cards when not.
private final class PagedCards: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [String]

    init(count: Int) {
        ids = (0..<count).map { "card_\($0)" }
    }

    func addAtTop(_ id: String) { lock.withLock { ids.insert(id, at: 0) } }

    func answer(_ body: [String: Any]) -> (Int, Any) {
        let options = body["paginationOpts"] as? [String: Any] ?? [:]
        let cursor = options["cursor"] as? String
        let end = options["endCursor"] as? String
        let size = (options["numItems"] as? NSNumber)?.intValue ?? 0
        let ids = lock.withLock { self.ids }
        let start = cursor.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
        let stop = end.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 } ?? min(start + size, ids.count)
        let page = Array(ids[start..<max(start, stop)])
        let summaries = page.map { ["_id": $0, "_creationTime": 0, "type": "text", "title": $0] as [String: Any] }
        return (200, ["page": summaries,
                      "isDone": end == nil && stop >= ids.count,
                      "continueCursor": end ?? page.last ?? cursor ?? ""] as [String: Any])
    }
}

/// Waits, a little at a time, until `condition` holds.
@MainActor private func waitUntil(_ condition: () -> Bool) async {
    for _ in 0..<200 where !condition() {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

@Suite(.english) @MainActor struct CardPagerTests {
    @Test func loadingMorePinsThePageBeforeSoACardAddedAtTheTopGrowsIt() async throws {
        let cards = PagedCards(count: CardPager.pageSize + 10)
        let transport = ScriptedTransport { _, body in cards.answer(body) }
        let backend = try await signedInBackend(transport)
        let pager = CardPager(backend: backend)

        pager.load([:])
        await waitUntil { pager.cards.count == CardPager.pageSize }
        pager.loadMore()
        await waitUntil { pager.cards.count == CardPager.pageSize + 10 }

        let lastOfFirstPage = "card_\(CardPager.pageSize - 1)"
        let firstPageReads = transport.requests.compactMap { $0.1["paginationOpts"] as? [String: Any] }
            .filter { $0["cursor"] is NSNull }
        #expect(firstPageReads.last?["endCursor"] as? String == lastOfFirstPage,
                "the first page now reads up to where the second starts")

        cards.addAtTop("card_new")
        backend.refresh()
        await waitUntil { pager.cards.first?.id == "card_new" }

        let expected = ["card_new"] + (0..<CardPager.pageSize + 10).map { "card_\($0)" }
        #expect(pager.cards.map(\.id) == expected, "no card falls between the pages")
    }
}
