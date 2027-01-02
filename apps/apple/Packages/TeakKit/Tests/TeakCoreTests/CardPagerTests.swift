import Foundation
import Testing
@testable import TeakCore

private final class PagedCards: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [String]
    private let favoriteEvery: Int

    init(count: Int, favoriteEvery: Int = .max) {
        self.favoriteEvery = favoriteEvery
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
        let items = page.map { id in
            wireCard(id, ["isFavorited": (Int(id.dropFirst(5)) ?? 1) % favoriteEvery == 0])
        }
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

    @Test func theAppOpensWithTheCardsKeptFromLastTimeThenReadsThemAgain() async throws {
        let store = FirstPageStore(directory: Fixture.tempDirectory())
        let cards = PagedCards(count: 300)
        try await opened(cards, store)
        cards.addAtTop("card_new")

        let (transport, backend) = try await relaunch(cards)
        let pager = CardPager(backend: backend, store: store)
        pager.load([:])
        #expect(!pager.isLoading && transport.count == 0)
        #expect(pager.cards.map(\.id) == (0..<20).map { "card_\($0)" })
        await waitUntil { pager.cards.first?.id == "card_new" }
        #expect(pager.cards.count == CardPager.pageSize)
    }

    @Test func theCardsKeptOpenOnlyForTheirOwnerAndNotAfterSigningOut() async throws {
        let store = FirstPageStore(directory: Fixture.tempDirectory())
        let cards = PagedCards(count: 300)
        try await opened(cards, store)
        #expect(store.page(of: "user_someone_else") == nil)

        store.clear()
        let (_, backend) = try await relaunch(cards)
        let pager = CardPager(backend: backend, store: store)
        pager.load([:])
        #expect(pager.isLoading && pager.cards.isEmpty)
    }

    @Test func aReadThatSigningOutOvertakesIsNotKept() {
        let store = FirstPageStore(directory: Fixture.tempDirectory())
        let started = store.generation
        store.clear()
        store.save(Data("{}".utf8), of: "user_a", since: started)
        #expect(store.page(of: "user_a") == nil)
    }

    @Test func offlineTheCardsKeptStayOnScreenAndAreMarkedStale() async throws {
        let store = FirstPageStore(directory: Fixture.tempDirectory())
        try await opened(PagedCards(count: 300), store)
        let backend = try await signedInBackend(ScriptedTransport { _, _ in throw URLError(.notConnectedToInternet) },
                                                resuming: true)
        let pager = CardPager(backend: backend, store: store)
        pager.load([:])
        await waitUntil { pager.error != nil }
        #expect(pager.isStale && pager.cards.count == CardPager.pageSize)
    }

    @Test func favoritesOpenWithTheNewestCardsThatMatch() async throws {
        let cards = PagedCards(count: 300, favoriteEvery: 7)
        let transport = ScriptedTransport { request, _ in cards.answer(request) }
        let pager = CardPager(backend: try await signedInBackend(transport))
        pager.load([:])
        await waitUntil { !pager.isLoading }
        pager.load(["favorited": "true"])
        #expect(pager.cards.map(\.id) == ["card_0", "card_7", "card_14"])
        #expect(!pager.isLoading && !pager.isDone)
        pager.load(["favorited": "true", "sort": "oldest"])
        #expect(pager.isLoading && pager.cards.isEmpty, "the newest cards don't start another order")
    }

    @Test func aViewReadAheadOpensAtOnce() async throws {
        let (pager, transport, _, _) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { !pager.isLoading }
        pager.prefetch([["folder": "f1"], ["folder": "f2"]])
        await waitUntil { transport.count == 3 }
        try await Task.sleep(for: .milliseconds(50))
        pager.load(["folder": "f2"])
        #expect(!pager.isLoading && pager.cards.count == CardPager.pageSize)
    }

    @Test func aSearchReadAheadIsNotReadTwiceUnlessSomethingWasWritten() async throws {
        let (pager, transport, cards, backend) = try await pager(count: 300)
        pager.load([:])
        await waitUntil { !pager.isLoading }
        pager.readAhead(["q": "red"])
        #expect(pager.cards.count == CardPager.pageSize, "the cards shown stay until the search is loaded")
        pager.load(["q": "red"])
        await waitUntil { !pager.isLoading }
        #expect(transport.count == 2)

        pager.readAhead(["q": "blue"])
        await waitUntil { transport.count == 3 }
        cards.addAtTop("card_new")
        backend.refresh()
        pager.load(["q": "blue"])
        await waitUntil { pager.cards.first?.id == "card_new" }
        #expect(pager.cards.first?.id == "card_new")
    }

    /// An earlier run of the app, which read the library.
    private func opened(_ cards: PagedCards, _ store: FirstPageStore) async throws {
        let backend = try await relaunch(cards).1
        let pager = CardPager(backend: backend, store: store)
        pager.load([:])
        await waitUntil { !pager.isLoading }
        pager.stop()
        #expect(store.page(of: backend.session.resumedUser?.id ?? "") != nil)
    }

    private func relaunch(_ cards: PagedCards) async throws -> (ScriptedTransport, TeakBackend) {
        let transport = ScriptedTransport { request, _ in cards.answer(request) }
        return (transport, try await signedInBackend(transport, resuming: true))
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
