import Foundation
import Testing
@testable import TeakCore

/// A backend signed in with a stored session; WorkOS refuses to refresh it, so a refused token signs out.
private func signedInBackend(_ transport: ScriptedTransport, pollInterval: Duration = .seconds(60)) async throws
    -> TeakBackend {
    let storage = MemoryStorage(Fixture.stored(expiry: Date().addingTimeInterval(3600)))
    let session = TeakSession(storage: storage,
                              lock: FileCredentialLock(directory: Fixture.tempDirectory(), environment: "test"),
                              transport: ScriptedTransport { _, _ in (400, ["error": "invalid_grant"]) })
    _ = try await session.restore()
    return TeakBackend(appAPIURL: URL(string: "https://x.convex.site")!, session: session, transport: transport,
                       pollInterval: pollInterval)
}

/// Waits, a little at a time, until `condition` holds.
private func eventually(_ condition: @Sendable () -> Bool) async {
    for _ in 0..<200 where !condition() {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

private struct Count: Decodable, Equatable {
    let count: Int
}

private struct Summaries: Decodable, Equatable {
    struct Summary: Decodable, Equatable {
        let _id: String
        let isProcessing: Bool?
    }

    let page: [Summary]
}

@Suite(.english) struct BackendTests {
    @Test func aLiveViewReadsAgainWhenAskedAndPassesOnOnlyChanges() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { _, _ in
            (200, ["count": [1, 1, 2][min(reads.next(), 2)]])
        }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe("cards:trashCount", [:], as: Count.self).makeAsyncIterator()

        #expect(try await view.next() == Count(count: 1))
        backend.refresh()
        await eventually { transport.count == 2 }
        backend.refresh()
        // The second read answered the same, so the next value is the third's.
        #expect(try await view.next() == Count(count: 2))
        #expect(transport.count == 3)
    }

    @Test func aViewShowingWorkInProgressReadsOnItsOwnUntilItSettles() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { _, _ -> (Int, Any) in
            reads.next() == 0
                ? (200, ["page": [["_id": "card_1", "isProcessing": true]]])
                : (200, ["page": [["_id": "card_1"]]])
        }
        let backend = try await signedInBackend(transport, pollInterval: .milliseconds(20))
        var view = backend.subscribe("cards:searchMobileCardSummariesPaginated", [:], as: Summaries.self)
            .makeAsyncIterator()

        _ = try await view.next()
        #expect(try await view.next() == Summaries(page: [.init(_id: "card_1", isProcessing: nil)]))
        let settled = transport.count
        try await Task.sleep(for: .milliseconds(150))
        #expect(transport.count == settled, "nothing left to watch, so it waits to be asked")
    }

    @Test func writesGoOutOneAtATimeInTheOrderTheyWereMade() async throws {
        let firstAnswered = Hold()
        let transport = ScriptedTransport { _, body in
            if body["name"] as? String == "first" { await firstAnswered.wait() }
            return (200, NSNull())
        }
        let backend = try await signedInBackend(transport)

        let first = Task { let _: ConvexVoid = try await backend.mutation("folders:updateFolder", ["name": "first"]) }
        await eventually { transport.count == 1 }
        let second = Task { let _: ConvexVoid = try await backend.mutation("folders:updateFolder", ["name": "second"]) }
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
            appFunction(request) == "cards:trashCount" ? (200, ["count": reads.next()]) : (200, NSNull())
        }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe("cards:trashCount", [:], as: Count.self).makeAsyncIterator()

        #expect(try await view.next() == Count(count: 0))
        let _: ConvexVoid = try await backend.mutation("cards:emptyTrash", [:])
        #expect(try await view.next() == Count(count: 1))
    }

    @Test func aSignedOutReadEndsTheView() async throws {
        let transport = ScriptedTransport { _, _ in (401, ["code": "UNAUTHENTICATED", "error": "Sign in"]) }
        let backend = try await signedInBackend(transport)
        var view = backend.subscribe("cards:trashCount", [:], as: Count.self).makeAsyncIterator()
        await #expect(throws: TeakError.signedOut) { _ = try await view.next() }
    }

    @Test func signedOutCallsGoWithoutATokenSoTheAuthModeStillReads() async throws {
        let session = TeakSession(storage: MemoryStorage(),
                                  lock: FileCredentialLock(directory: Fixture.tempDirectory(), environment: "test"))
        _ = try await session.restore()
        let transport = ScriptedTransport { request, _ in
            if request.value(forHTTPHeaderField: "Authorization") != nil { return (401, ["code": "UNAUTHENTICATED"]) }
            return appFunction(request) == "auth:getAuthMode" ? (200, ["count": 1]) : (401, ["code": "UNAUTHENTICATED"])
        }
        let backend = TeakBackend(appAPIURL: URL(string: "https://x.convex.site")!, session: session, transport: transport)
        var authMode = backend.subscribe("auth:getAuthMode", [:], as: Count.self).makeAsyncIterator()
        #expect(try await authMode.next() == Count(count: 1))
        var trash = backend.subscribe("cards:trashCount", [:], as: Count.self).makeAsyncIterator()
        await #expect(throws: TeakError.signedOut) { _ = try await trash.next() }
    }

    @Test func readsWorkInProgressTheWayTheWebDoes() {
        func holds(_ json: String) -> Bool { WorkInProgress.holds(Data(json.utf8)) }
        #expect(holds(#"{"processingStatus":{"ai":{"status":"pending"}}}"#))
        #expect(holds(#"{"processingStatus":{"archive":{"status":"in_progress"}}}"#))
        #expect(!holds(#"{"processingStatus":{"ai":{"status":"completed"}}}"#))
        #expect(holds(#"{"page":[{"_id":"a"},{"_id":"b","isProcessing":true}]}"#))
        #expect(holds(#"{"job":{"status":"running"},"canStartNew":false}"#))
        #expect(holds(#"{"items":[],"isRefreshing":true}"#))
        #expect(!holds(#"{"items":[],"isRefreshing":false}"#))
        #expect(!holds("null"))
    }
}

/// Holds whoever waits until it's released.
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
