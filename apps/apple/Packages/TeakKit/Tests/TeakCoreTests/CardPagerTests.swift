import Foundation
import Testing
@testable import TeakCore

/// A card list that pages like `GET /v1/cards`: a cursor is the last card a page read, and a page holds `limit`
/// cards from just after it.
private final class PagedCards: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [String]

    init(count: Int) {
        ids = (0..<count).map { "card_\($0)" }
    }

    func addAtTop(_ id: String) { lock.withLock { ids.insert(id, at: 0) } }

    func answer(_ request: URLRequest) -> (Int, Any) {
        let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let cursor = query.first { $0.name == "cursor" }?.value
        let size = query.first { $0.name == "limit" }?.value.flatMap(Int.init) ?? 50
        let ids = lock.withLock { self.ids }
        let start = cursor.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
        let stop = min(start + size, ids.count)
        let page = Array(ids[start..<max(start, stop)])
        let items = page.map { ["id": $0, "createdAt": 0, "type": "text", "title": $0] as [String: Any] }
        let hasMore = stop < ids.count
        return (200, ["items": items,
                      "pageInfo": ["hasMore": hasMore, "nextCursor": hasMore ? page.last! : NSNull()] as [String: Any]]
            as [String: Any])
    }
}

/// Waits, a little at a time, until `condition` holds.
@MainActor private func waitUntil(_ condition: () -> Bool) async {
    for _ in 0..<200 where !condition() {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

@Suite(.english) @MainActor struct CardPagerTests {
    @Test func eachReadChainsThePagesSoACardAddedAtTheTopMovesTheRestAlong() async throws {
        let cards = PagedCards(count: CardPager.pageSize + 10)
        let transport = ScriptedTransport { request, _ in cards.answer(request) }
        let backend = try await signedInBackend(transport)
        let pager = CardPager(backend: backend)

        pager.load([:])
        await waitUntil { pager.cards.count == CardPager.pageSize }
        #expect(!pager.isDone)
        pager.loadMore()
        await waitUntil { pager.cards.count == CardPager.pageSize + 10 }
        #expect(pager.isDone)

        cards.addAtTop("card_new")
        backend.refresh()
        await waitUntil { pager.cards.first?.id == "card_new" }

        let expected = ["card_new"] + (0..<CardPager.pageSize + 10).map { "card_\($0)" }
        #expect(pager.cards.map(\.id) == expected, "no card falls between the pages")
        let lastRead = transport.requests.suffix(2).map { URLComponents(url: $0.0.url!, resolvingAgainstBaseURL: false)!
            .queryItems!.first { $0.name == "cursor" }?.value }
        #expect(lastRead == [nil, "card_\(CardPager.pageSize - 2)"], "the second page starts where the first now ends")
    }
}
