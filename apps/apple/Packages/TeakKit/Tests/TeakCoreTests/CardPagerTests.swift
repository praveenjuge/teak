import Foundation
import Testing
@testable import TeakCore

private final class PagedCards: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [String]

    init(count: Int) {
        ids = (0..<count).map { "card_\($0)" }
    }

    func addAtTop(_ id: String) { lock.withLock { ids.insert(id, at: 0) } }

    func remove(_ id: String) { lock.withLock { ids.removeAll { $0 == id } } }

    func answer(_ request: URLRequest) -> (Int, Any) {
        let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let cursor = query.first { $0.name == "cursor" }?.value
        let size = query.first { $0.name == "limit" }?.value.flatMap(Int.init) ?? 50
        let ids = lock.withLock { self.ids }
        let start = cursor.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
        let stop = min(start + size, ids.count)
        let page = Array(ids[start..<max(start, stop)])
        let items = page.map { wireCard($0) }
        let hasMore = stop < ids.count
        return (200, ["items": items,
                      "pageInfo": ["hasMore": hasMore, "nextCursor": hasMore ? page.last! : NSNull()] as [String: Any]]
            as [String: Any])
    }
}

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
    }

    @Test func scrollingOnReadsOnlyTheNextPage() async throws {
        let (pager, transport, _, _) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { pager.cards.count == CardPager.pageSize }

        for page in 1...3 {
            pager.loadMore()
            await waitUntil { pager.cards.count == CardPager.pageSize + page * CardPager.nextPageSize }
        }
        #expect(pager.cards.map(\.id) == (0..<200).map { "card_\($0)" })
        #expect(cursors(transport) == [nil, "card_19", "card_79", "card_139"])
    }

    @Test func readingALongListAgainTakesTheFewestPagesTheAPIAllows() async throws {
        let (pager, transport, cards, backend) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { pager.cards.count == CardPager.pageSize }
        for page in 1...4 {
            pager.loadMore()
            await waitUntil { pager.cards.count == CardPager.pageSize + page * CardPager.nextPageSize }
        }
        let before = transport.count
        cards.remove("card_150")
        backend.refresh()
        await waitUntil { !pager.cards.contains { $0.id == "card_150" } }

        #expect(pager.cards.map(\.id) == (0..<261).filter { $0 != 150 }.map { "card_\($0)" })
        #expect(cursors(transport).dropFirst(before) == [nil, "card_99", "card_200"])
    }

    @Test func aPageAskedForAfterAChangeReadsFromTheTop() async throws {
        let (pager, _, cards, backend) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { pager.cards.count == CardPager.pageSize }

        cards.addAtTop("card_new")
        backend.refresh()
        pager.loadMore()
        await waitUntil { pager.cards.count == CardPager.pageSize + CardPager.nextPageSize }
        #expect(pager.cards.map(\.id) == ["card_new"] + (0..<79).map { "card_\($0)" })
    }

    @Test func goingBackToAnEarlierViewShowsItsCardsAtOnceThenReadsThemAgain() async throws {
        let (pager, transport, cards, _) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { pager.cards.count == CardPager.pageSize }
        pager.load(["type": "link"])
        #expect(pager.isLoading && pager.cards.isEmpty)
        await waitUntil { !pager.isLoading }

        cards.addAtTop("card_new")
        let before = transport.count
        pager.load([:])
        #expect(!pager.isLoading)
        #expect(pager.cards.map(\.id) == (0..<20).map { "card_\($0)" })
        pager.loadMore()
        await waitUntil { pager.cards.count == CardPager.pageSize + CardPager.nextPageSize }
        #expect(pager.cards.map(\.id) == ["card_new"] + (0..<79).map { "card_\($0)" })
        #expect(cursors(transport).dropFirst(before) == [nil, "card_18"], "the page waits for the cards shown to be read again")
    }

    @Test func aWriteMakesAnEarlierViewLoadAgain() async throws {
        let (pager, _, _, backend) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { !pager.isLoading }
        pager.load(["type": "link"])
        await waitUntil { !pager.isLoading }
        _ = try? await backend.send(V1.emptyTrash)
        pager.load([:])
        #expect(pager.isLoading && pager.cards.isEmpty)
    }

    @Test func aResetForgetsEveryViewsCards() async throws {
        let (pager, _, _, _) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { !pager.isLoading }
        pager.load(["type": "link"])
        await waitUntil { !pager.isLoading }
        pager.reset()
        #expect(pager.cards.isEmpty)
        pager.load([:])
        #expect(pager.isLoading && pager.cards.isEmpty)
    }

    private func pager(count: Int) async throws -> (CardPager, ScriptedTransport, PagedCards, TeakBackend) {
        let cards = PagedCards(count: count)
        let transport = ScriptedTransport { request, _ in cards.answer(request) }
        let backend = try await signedInBackend(transport)
        return (CardPager(backend: backend), transport, cards, backend)
    }

    private func cursors(_ transport: ScriptedTransport) -> [String?] {
        transport.requests.map { URLComponents(url: $0.0.url!, resolvingAgainstBaseURL: false)?
            .queryItems?.first { $0.name == "cursor" }?.value }
    }
}
