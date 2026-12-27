import Foundation
import Testing
@testable import TeakCore

func signedInBackend(_ transport: ScriptedTransport, pollInterval: Duration = .seconds(60)) async throws
    -> TeakBackend {
    let storage = MemoryStorage(Fixture.stored(expiry: Date().addingTimeInterval(3600)))
    let session = TeakSession(storage: storage,
                              lock: FileCredentialLock(directory: Fixture.tempDirectory(), environment: "test"),
                              transport: ScriptedTransport { _, _ in (400, ["error": "invalid_grant"]) })
    _ = try await session.restore()
    return TeakBackend(apiURL: URL(string: "https://api.example.test")!, session: session, transport: transport,
                       pollInterval: pollInterval)
}

private func eventually(_ condition: @Sendable () -> Bool) async {
    for _ in 0..<200 where !condition() {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

private struct Count: Decodable, Equatable {
    let count: Int
}

private let trashCount = APIRequest<Count>("GET", "v1/trash/count")

private struct Page: Decodable, Equatable {
    struct Item: Decodable, Equatable {
        let id: String
        let processingStatus: [String: [String: String]]?
    }

    let items: [Item]
}

@Suite(.english) struct BackendTests {
    @Test func aLiveViewReadsAgainWhenAskedAndPassesOnOnlyChanges() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { _, _ in
            (200, ["count": [1, 1, 2][min(reads.next(), 2)]])
        }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe(trashCount).makeAsyncIterator()

        #expect(try await view.next() == Count(count: 1))
        backend.refresh()
        await eventually { transport.count == 2 }
        backend.refresh()
        #expect(try await view.next() == Count(count: 2))
        #expect(transport.count == 3)
    }

    @Test func aViewShowingWorkInProgressReadsOnItsOwnUntilItSettles() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { _, _ -> (Int, Any) in
            reads.next() == 0
                ? (200, ["items": [["id": "card_1", "processingStatus": ["ai": ["status": "pending"]]]]])
                : (200, ["items": [["id": "card_1"]]])
        }
        let backend = try await signedInBackend(transport, pollInterval: .milliseconds(20))
        var view = backend.subscribe(APIRequest<Page>("GET", "v1/cards")).makeAsyncIterator()

        _ = try await view.next()
        #expect(try await view.next() == Page(items: [.init(id: "card_1", processingStatus: nil)]))
        let settled = transport.count
        try await Task.sleep(for: .milliseconds(150))
        #expect(transport.count == settled, "nothing left to watch, so it waits to be asked")
    }

    @Test func writesGoOutOneAtATimeInTheOrderTheyWereMade() async throws {
        let firstAnswered = Hold()
        let transport = ScriptedTransport { _, body in
            if body["name"] as? String == "first" { await firstAnswered.wait() }
            return (200, ["id": "f", "name": "x", "kind": "manual", "cardCount": 0, "createdAt": 1, "updatedAt": 1])
        }
        let backend = try await signedInBackend(transport)

        let first = Task { _ = try await backend.send(V1.updateFolder("f", V1Wire.FolderUpdateRequest(name: "first"))) }
        await eventually { transport.count == 1 }
        let second = Task { _ = try await backend.send(V1.updateFolder("f", V1Wire.FolderUpdateRequest(name: "second"))) }
        try await Task.sleep(for: .milliseconds(50))
        #expect(transport.count == 1, "the second waits for the first's answer")

        await firstAnswered.release()
        try await first.value
        try await second.value
        #expect(transport.requests.map { $0.1["name"] as? String } == ["first", "second"])
    }

    @Test func aWriteMakesLiveViewsReadAgain() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { request, _ -> (Int, Any) in
            route(request) == "GET v1/trash/count" ? (200, ["count": reads.next()] as [String: Any])
                : (200, ["count": 0, "more": false] as [String: Any])
        }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe(trashCount).makeAsyncIterator()

        #expect(try await view.next() == Count(count: 0))
        _ = try await backend.send(V1.emptyTrash)
        #expect(try await view.next() == Count(count: 1))
    }

    @Test func recordingThatACardWasOpenedLeavesLiveViewsAsTheyAre() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { request, _ -> (Int, Any) in
            route(request) == "GET v1/trash/count" ? (200, ["count": reads.next()] as [String: Any]) : (204, [:] as [String: Any])
        }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe(trashCount).makeAsyncIterator()

        #expect(try await view.next() == Count(count: 0))
        _ = try await backend.send(V1.recordOpened("c1"))
        try await Task.sleep(for: .milliseconds(300))
        #expect(transport.requests.map { route($0.0) } == ["GET v1/trash/count", "POST v1/cards/c1/opened"])
    }

    @Test func aRevisitDeckAsksForTheViewAndLeavesLiveViewsAsTheyAre() async throws {
        let transport = ScriptedTransport { request, _ -> (Int, Any) in
            route(request) == "GET v1/trash/count" ? (200, ["count": 0] as [String: Any])
                : (200, ["items": [], "hasMore": true] as [String: Any])
        }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe(trashCount).makeAsyncIterator()
        #expect(try await view.next() == Count(count: 0))

        let zone = try #require(TimeZone(identifier: "Asia/Kolkata"))
        let query = LibraryQuery(text: "posters", filters: LibraryFilters(favoritesOnly: true, types: [.link]), sort: .shuffle(seed: 4))
        let request = V1.revisitDeck(query, seen: ["c0"], startOver: true, timeZone: zone)
        #expect(request.body == .object(["q": "posters", "type": ["link"], "favorited": true, "timeZone": "Asia/Kolkata",
                                         "seen": ["c0"], "startOver": true]))
        let deck = try await backend.send(request)
        #expect(deck.cards.isEmpty)
        #expect(deck.hasMore)
        _ = try await backend.send(V1.recordRevisited("c1", kept: false))
        try await Task.sleep(for: .milliseconds(300))
        #expect(transport.requests.map { route($0.0) }
            == ["GET v1/trash/count", "POST v1/cards/revisit", "POST v1/cards/c1/revisited"])
    }

    @Test func aSignedOutReadEndsTheView() async throws {
        let transport = ScriptedTransport { _, _ in (401, ["code": "UNAUTHENTICATED", "error": "Sign in"]) }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe(trashCount).makeAsyncIterator()
        await #expect(throws: TeakError.signedOut) { _ = try await view.next() }
    }

    @Test func signedOutCallsGoWithoutATokenSoTheAuthConfigStillReads() async throws {
        let session = TeakSession(storage: MemoryStorage(),
                                  lock: FileCredentialLock(directory: Fixture.tempDirectory(), environment: "test"))
        _ = try await session.restore()
        let transport = ScriptedTransport { request, _ in
            if request.value(forHTTPHeaderField: "Authorization") != nil { return (401, ["code": "UNAUTHENTICATED"]) }
            return route(request) == "GET v1/auth/config" ? (200, ["count": 1]) : (401, ["code": "UNAUTHENTICATED"])
        }
        let backend = TeakBackend(apiURL: URL(string: "https://api.example.test")!, session: session, transport: transport)
        var authConfig = backend.subscribe(APIRequest<Count>("GET", "v1/auth/config")).makeAsyncIterator()
        #expect(try await authConfig.next() == Count(count: 1))
        var trash = backend.subscribe(trashCount).makeAsyncIterator()
        await #expect(throws: TeakError.signedOut) { _ = try await trash.next() }
    }

    @Test func theSafariExtensionFindsAnEarlierSaveAndTheLibrarysTags() async throws {
        let page = "https://example.com/a?b=1&c=2"
        let transport = ScriptedTransport { request, _ in
            switch route(request) {
            case "GET v1/cards/duplicate":
                let url = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                    .queryItems?.first { $0.name == "url" }?.value
                return (200, ["cardId": url == page ? "card_1" as Any : NSNull()])
            case "GET v1/tags": return (200, ["items": [["name": "design", "count": 3]], "isComplete": true])
            default: return (404, [:])
            }
        }
        let backend = try await signedInBackend(transport)
        #expect(try await backend.send(V1.duplicateCard(url: page)) == "card_1")
        #expect(try await backend.send(V1.duplicateCard(url: "https://example.com/new")) == nil)
        #expect(try await backend.send(V1.tags) == [TagSummary.Item(name: "design", count: 3)])
    }

    @Test func readsWorkInProgressTheWayTheWebDoes() {
        func holds(_ json: String) -> Bool { WorkInProgress.holds(Data(json.utf8)) }
        #expect(holds(#"{"processingStatus":{"ai":{"status":"pending"}}}"#))
        #expect(holds(#"{"processingStatus":{"archive":{"status":"in_progress"}}}"#))
        #expect(!holds(#"{"processingStatus":{"ai":{"status":"completed"}}}"#))
        #expect(holds(#"{"items":[{"id":"a"},{"id":"b","processingStatus":{"ai":{"status":"pending"}}}]}"#))
        #expect(holds(#"[{"items":[]},{"items":[{"processingStatus":{"ai":{"status":"in_progress"}}}]}]"#))
        #expect(holds(#"{"job":{"status":"running"},"canStartNew":false}"#))
        #expect(holds(#"{"summary":{"items":[],"isRefreshing":true}}"#))
        #expect(!holds(#"{"summary":{"items":[],"isRefreshing":false}}"#))
        #expect(!holds("null"))
    }
}

private actor Hold {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func release() {
        isOpen = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}
