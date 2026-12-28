import Foundation
import Testing
@testable import TeakCore

/// A socket the test speaks for: what the app sent, and what the vault says next.
private final class ScriptedSocket: LiveConnection, @unchecked Sendable {
    private let lock = NSLock()
    private var _sent: [String] = []
    private let incoming: AsyncStream<String>
    private let vault: AsyncStream<String>.Continuation

    init() { (incoming, vault) = AsyncStream.makeStream() }

    var sent: [String] { lock.withLock { _sent } }

    func say(_ change: String) {
        vault.yield(#"{"_tag":"Chunk","requestId":"1","values":[\#(change)]}"#)
    }

    func send(_ text: String) async throws { lock.withLock { _sent.append(text) } }

    func receive() async throws -> String {
        for await text in incoming { return text }
        throw URLError(.networkConnectionLost)
    }

    func close() { vault.finish() }
}

private final class ScriptedSockets: @unchecked Sendable {
    private let lock = NSLock()
    private var _opened: [(url: URL, protocols: [String], socket: ScriptedSocket)] = []

    var opened: [(url: URL, protocols: [String], socket: ScriptedSocket)] { lock.withLock { _opened } }

    func connect(_ url: URL, _ protocols: [String]) -> any LiveConnection {
        let socket = ScriptedSocket()
        lock.withLock { _opened.append((url, protocols, socket)) }
        return socket
    }
}

private struct Rows: Decodable {
    struct Row: Decodable {
        let path: String
        let query: [String: [String]]?
        let change: LibraryChange
        let shows: Bool
    }

    let rows: [Row]
}

private struct Count: Decodable, Equatable {
    let count: Int
}

private struct Work: Decodable, Equatable {
    let status: String
}

private struct Titled: Decodable {
    let title: String
}

private let titledCard = APIRequest<Titled>("GET", "v1/cards/a")
private let firstCard = APIRequest<Count>("GET", "v1/cards/a")

private func eventually(_ condition: @Sendable () -> Bool) async {
    for _ in 0..<300 where !condition() {
        try? await Task.sleep(for: .milliseconds(10))
    }
}

private func followedBackend(_ transport: ScriptedTransport, _ sockets: ScriptedSockets,
                             pingEvery: Duration = .seconds(60)) async throws -> (TeakBackend, Task<Void, Never>) {
    let session = TeakSession(storage: MemoryStorage(Fixture.stored(expiry: Date().addingTimeInterval(3600))),
                              lock: FileCredentialLock(directory: Fixture.tempDirectory(), environment: "test"),
                              transport: ScriptedTransport { _, _ in (400, ["error": "invalid_grant"]) })
    _ = try await session.restore()
    let api = URL(string: "https://api.example.test/api")!
    let backend = TeakBackend(apiURL: api, session: session, transport: transport, pollInterval: .milliseconds(20),
                              live: LiveLibrary(apiURL: api, pingEvery: pingEvery, connect: sockets.connect))
    return (backend, Task { await backend.followLibrary() })
}

@Suite(.english) struct LiveLibraryTests {
    @Test func aViewReadsAgainForTheChangesItShows() {
        let fixture: Rows = Fixtures.load("liveChanges")
        for row in fixture.rows {
            let scope = LiveScope(path: row.path, query: QueryParams(row.query ?? [:]))
            #expect(scope.shows(row.change) == row.shows, "\(row.path) \(row.change)")
        }
    }

    @Test func opensTheVaultsSocketWithTheSessionsToken() async throws {
        let sockets = ScriptedSockets()
        let (_, following) = try await followedBackend(ScriptedTransport { _, _ in (200, [:]) }, sockets)
        defer { following.cancel() }
        await eventually { sockets.opened.first?.socket.sent.count == 2 }

        let opened = try #require(sockets.opened.first)
        #expect(opened.url.absoluteString == "wss://api.example.test/api/app/live")
        #expect(opened.protocols.first == "teak-live")
        #expect(opened.protocols.last?.hasPrefix("teak-auth.") == true)
        #expect(opened.socket.sent.contains { $0.contains(#""tag":"WatchLibrary""#) })
        #expect(opened.socket.sent.contains(LiveLibrary.ping))
    }

    @Test func aChangeReadsAgainTheViewsThatShowIt() async throws {
        let reads = Counter()
        let transport = ScriptedTransport { _, _ in (200, ["count": reads.next()]) }
        let sockets = ScriptedSockets()
        let (backend, following) = try await followedBackend(transport, sockets)
        defer { following.cancel() }
        var view = backend.subscribe(firstCard).makeAsyncIterator()
        #expect(try await view.next() == Count(count: 0))
        await eventually { !sockets.opened.isEmpty }
        let socket = try #require(sockets.opened.first?.socket)

        socket.say(#"{"cardIds":["b"],"tables":[],"resync":false}"#)
        try await Task.sleep(for: .milliseconds(300))
        #expect(transport.count == 1, "another card's change")

        socket.say(#"{"cardIds":["a"],"tables":[],"resync":false}"#)
        #expect(try await view.next() == Count(count: 1))
        #expect(transport.count == 2)
    }

    @Test func aCardTheChangeBringsShowsWithoutARead() async throws {
        let transport = ScriptedTransport { _, _ in (200, ["id": "a", "title": "Read", "updatedAt": 5] as [String: Any]) }
        let sockets = ScriptedSockets()
        let (backend, following) = try await followedBackend(transport, sockets)
        defer { following.cancel() }
        var view = backend.subscribe(titledCard).makeAsyncIterator()
        #expect(try await view.next()?.title == "Read")
        await eventually { sockets.opened.first?.socket.sent.isEmpty == false }
        let socket = try #require(sockets.opened.first?.socket)
        #expect(socket.sent.contains { $0.contains(#""payload":{"cards":true}"#) })

        socket.say(#"{"cardIds":["b","a"],"cards":[{"id":"b","title":"Other"},{"id":"a","title":"Brought","updatedAt":6}],"deletedIds":[]}"#)
        #expect(try await view.next()?.title == "Brought")
        try await Task.sleep(for: .milliseconds(300))
        #expect(transport.count == 1)

        // Older than what's shown, left out, or asked for by the app: read.
        socket.say(#"{"cardIds":["a"],"cards":[{"id":"a","title":"Old","updatedAt":1}]}"#)
        #expect(try await view.next()?.title == "Read")
        socket.say(#"{"cardIds":["a"],"cards":[{"id":"a","title":"Brought again","updatedAt":7}]}"#)
        #expect(try await view.next()?.title == "Brought again")
        socket.say(#"{"cardIds":["a"],"cards":[],"deletedIds":[]}"#)
        #expect(try await view.next()?.title == "Read")
        #expect(transport.count == 3)
        backend.refresh()
        await eventually { transport.count == 4 }
        #expect(transport.count == 4)
    }

    @Test func withTheSocketUpWorkInProgressIsWatchedNotPolled() async throws {
        let transport = ScriptedTransport { _, _ in (200, ["status": "running", "isProcessing": true] as [String: Any]) }
        let sockets = ScriptedSockets()
        let (backend, following) = try await followedBackend(transport, sockets)
        defer { following.cancel() }
        await eventually { !sockets.opened.isEmpty }
        let socket = try #require(sockets.opened.first?.socket)
        socket.say(#"{"cardIds":[],"tables":[],"resync":true}"#)
        try await Task.sleep(for: .milliseconds(100))

        var view = backend.subscribe(APIRequest<Work>("GET", "v1/tags/operations/o")).makeAsyncIterator()
        _ = try await view.next()
        try await Task.sleep(for: .milliseconds(300))
        #expect(transport.count == 1)

        transport.respond { _, _ in (200, ["status": "completed"]) }
        socket.say(#"{"cardIds":[],"tables":["tag_operations"],"resync":false}"#)
        #expect(try await view.next() == Work(status: "completed"))
        #expect(transport.count == 2)
    }

    @Test func aDroppedSocketOpensAgainAndMeanwhileWorkIsPolled() async throws {
        let transport = ScriptedTransport { _, _ in (200, ["status": "running", "isProcessing": true] as [String: Any]) }
        let sockets = ScriptedSockets()
        let (backend, following) = try await followedBackend(transport, sockets)
        defer { following.cancel() }
        await eventually { !sockets.opened.isEmpty }
        sockets.opened.first?.socket.close()

        var view = backend.subscribe(APIRequest<Work>("GET", "v1/tags/operations/o")).makeAsyncIterator()
        _ = try await view.next()
        await eventually { transport.count >= 3 }
        #expect(transport.count >= 3)
        await eventually { sockets.opened.count == 2 }
        #expect(sockets.opened.count == 2)
    }

    @Test func aSocketThatGoesQuietIsReplaced() async throws {
        let sockets = ScriptedSockets()
        let (_, following) = try await followedBackend(ScriptedTransport { _, _ in (200, [:]) }, sockets,
                                                       pingEvery: .milliseconds(50))
        defer { following.cancel() }
        await eventually { sockets.opened.count == 2 }
        #expect(sockets.opened.count == 2)
    }
}
