import Foundation
import os

public enum AuthOutcome: Sendable {
    case authenticated
    case noSession
}

/// The signed-in app's backend, over `/v1`. A live view (`subscribe`) reads when it starts, again whenever the
/// app comes back (`refresh`) and after every write, and again when the vault says over the live socket
/// (`followLibrary`) that something it shows changed. While the socket is down, it reads every few seconds
/// for a while after a write and while what it shows is still being worked on (a card being processed, a job
/// running, a summary being rebuilt). Writes go out one at a time, in the order they were made.
public final class TeakBackend: TeakCaller, @unchecked Sendable {
    /// How often a live view reads while there's work to watch and the live socket is down.
    public static let pollInterval: Duration = .milliseconds(2500)
    /// How often it does with the socket up, in case a change was missed.
    static let livePollInterval: Duration = .seconds(15)
    /// How long a read waits with the socket up, so a write's answer and the vault's word of it cause one read.
    static let settleTime: Duration = .milliseconds(100)
    /// How long after a write every live view keeps reading.
    public static let afterWriteWindow: TimeInterval = 20

    let api: TeakAPI
    let session: TeakSession
    private let pollInterval: Duration
    private let live: LiveLibrary
    private let signal = RefreshSignal()
    private let writes = WriteQueue()
    private let auth = AuthBroadcast()

    public convenience init(config: TeakConfig, session: TeakSession) {
        self.init(apiURL: config.apiURL, session: session, bootstrap: TeakServices.bootstrap(config: config, session: session))
    }

    public convenience init(apiURL: URL, session: TeakSession, transport: any HTTPTransport = URLSessionTransport(),
                            pollInterval: Duration = TeakBackend.pollInterval, bootstrap: TeakAPI.Bootstrap? = nil) {
        self.init(apiURL: apiURL, session: session, transport: transport, pollInterval: pollInterval,
                  bootstrap: bootstrap, live: LiveLibrary(apiURL: apiURL))
    }

    init(apiURL: URL, session: TeakSession, transport: any HTTPTransport, pollInterval: Duration,
         bootstrap: TeakAPI.Bootstrap? = nil, live: LiveLibrary) {
        self.session = session
        self.live = live
        self.pollInterval = pollInterval
        api = TeakAPI(baseURL: apiURL, transport: transport, bootstrap: bootstrap) {
            try await session.accessToken(forceRefresh: $0)
        }
    }

    @discardableResult
    public func authenticate() async throws -> AuthOutcome {
        do {
            guard try await session.accessToken() != nil else {
                await auth.set(false)
                return .noSession
            }
        } catch let error as TeakError where error.isSignedOut {
            await auth.set(false)
            return .noSession
        }
        await auth.set(true)
        return .authenticated
    }

    public func logout() async {
        await auth.set(false)
    }

    /// Whether calls are signed in, now and on every change.
    public func authStates() -> AsyncStream<Bool> {
        AsyncStream { continuation in
            let id = UUID()
            Task { await auth.add(id, continuation) }
            continuation.onTermination = { [auth] _ in Task { await auth.remove(id) } }
        }
    }

    /// Reads every live view again, such as when the app comes back to the foreground.
    public func refresh() {
        signal.fire()
    }

    /// Follows the account's library over the live socket until cancelled or signed out, connecting again with a
    /// fresh token whenever it drops.
    public func followLibrary() async {
        var backoff: Duration = .seconds(1)
        while !Task.isCancelled {
            let opened = ContinuousClock.now
            do {
                guard let token = try await session.accessToken() else { return }
                await live.follow(token: token) { [signal] in signal.fire($0) }
                signal.wentDown()
            } catch let error as TeakError where error.isSignedOut {
                return
            } catch {}
            if opened.duration(to: .now) > .seconds(60) { backoff = .seconds(1) }
            try? await Task.sleep(for: backoff)
            backoff = min(backoff * 2, .seconds(30))
        }
    }

    public func keepTokenFresh() async {
        var backoff: Duration = .seconds(1)
        while !Task.isCancelled {
            guard let expiresAt = await session.expiresAt else { return }
            let wait = max(0, expiresAt.timeIntervalSinceNow - TeakSession.refreshMargin + 5)
            try? await Task.sleep(for: .seconds(wait))
            if Task.isCancelled { return }
            do {
                guard try await session.accessToken() != nil else { return }
                backoff = .seconds(1)
            } catch {
                try? await Task.sleep(for: backoff)
                backoff = min(backoff * 2, .seconds(60))
            }
        }
    }

    /// A live view: the current result, then each change. A first read that fails, or a signed-out read, ends
    /// it with that error; a later failure (a dropped connection) keeps what it showed and reads again.
    public func subscribe<T>(_ request: APIRequest<T>) -> AsyncThrowingStream<T, any Error> {
        let scope = LiveScope(path: request.path, query: request.query)
        return subscribe(to: scope) { [api] brought in
            let data = if let brought { try brought.jsonData() } else { try await api.raw(request) }
            let updatedAt = scope.isOneCard ? (try? JSONDecoder().decode(CardTime.self, from: data))?.updatedAt : nil
            return LiveRead(key: data, working: WorkInProgress.holds(data), updatedAt: updatedAt) { try request.decode(data) }
        }
    }

    /// `read` is handed the view's answer when the vault's latest change brought it along and nothing else asks
    /// for a read.
    func subscribe<Key, T>(to scope: LiveScope,
                           _ read: @escaping @Sendable (_ brought: JSONValue?) async throws -> LiveRead<Key, T>)
        -> AsyncThrowingStream<T, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task { [signal, writes, pollInterval] in
                let view = signal.add(scope)
                defer { signal.remove(view) }
                var last: Key?
                var seen: RefreshSignal.Seen?
                var updatedAt: Double?
                while !Task.isCancelled {
                    let told = signal.told(view)
                    let brought = told.answer(since: seen, updatedAt: updatedAt)
                    let now = told.seen
                    seen = now
                    let started = ContinuousClock.now
                    var working = false
                    do {
                        let answer = try await read(brought)
                        working = answer.working
                        updatedAt = answer.updatedAt
                        if answer.key != last {
                            continuation.yield(try answer.value())
                            last = answer.key
                        }
                    } catch {
                        if last == nil || (error as? TeakError)?.isSignedOut == true {
                            continuation.finish(throwing: error)
                            return
                        }
                    }
                    let limit: Duration? = if signal.isLive {
                        working ? Self.livePollInterval : nil
                    } else {
                        await writes.endedWithin(Self.afterWriteWindow) || working ? pollInterval : nil
                    }
                    await signal.wait(view, since: now, for: .anything, atMost: limit)
                    guard signal.isLive, !Task.isCancelled,
                          signal.told(view).answer(since: now, updatedAt: updatedAt) == nil else { continue }
                    let early = scope.pace - started.duration(to: .now)
                    if early > .zero { await signal.wait(view, since: now, for: .asking, atMost: early) }
                    try? await Task.sleep(for: Self.settleTime)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Changes when a write starts and when live views are asked to read again: an answer read before then may
    /// be old.
    var dataVersion: Int { signal.version }

    /// Changes when the vault says something changed. A list read before then can still be shown while it's read
    /// again, but not added to.
    var liveVersion: Int { signal.liveVersion }

    /// A read goes straight out, as does a write no view shows. Any other write waits for the ones before it,
    /// then every live view reads again.
    public func send<Value>(_ request: APIRequest<Value>) async throws -> Value {
        guard !request.isRead, request.refreshesViews else { return try await api.send(request) }
        signal.invalidate()
        defer { refresh() }
        return try await writes.run { [api] in try await api.send(request) }
    }
}

/// What one read of a live view found. A view passes on `value` only when `key` changes, and reads again on its
/// own while `working`.
struct LiveRead<Key: Equatable & Sendable, Value: Sendable>: Sendable {
    let key: Key
    let working: Bool
    /// When the one card it shows last changed.
    var updatedAt: Double?
    let value: @Sendable () throws -> Value
}

private struct CardTime: Decodable {
    let updatedAt: Double?
}

/// Tells live views when to read again: all of them when asked, or those that show what a library change wrote.
final class RefreshSignal: Sendable {
    /// How often a view was told to read again.
    struct Seen: Equatable {
        var asks = 0
        var changes = 0
    }

    /// What a view was told so far, and the answer the latest change brought along, if any.
    struct Told {
        var seen = Seen()
        var brought: JSONValue?

        /// The vault's own answer, when its latest change is all that's new since `earlier` and it isn't older
        /// than the card shown.
        func answer(since earlier: Seen?, updatedAt: Double?) -> JSONValue? {
            guard let earlier, seen.asks == earlier.asks, seen.changes != earlier.changes,
                  case .object(let card)? = brought else { return nil }
            if let updatedAt, case .number(let time)? = card["updatedAt"], time < updatedAt { return nil }
            return brought
        }
    }

    enum Cause {
        case asking, anything
    }

    private struct View {
        let scope: LiveScope
        var told = Told()
        var waiter: (id: UUID, cause: Cause, continuation: CheckedContinuation<Void, Never>)?
    }

    private struct State {
        var version = 0
        var liveVersion = 0
        var isLive = false
        var views: [UUID: View] = [:]
    }

    private let state = OSAllocatedUnfairLock(initialState: State())

    var version: Int { state.withLock { $0.version } }

    var liveVersion: Int { state.withLock { $0.liveVersion } }

    /// Whether the vault is telling the app of its changes.
    var isLive: Bool { state.withLock { $0.isLive } }

    func add(_ scope: LiveScope) -> UUID {
        let id = UUID()
        state.withLock { $0.views[id] = View(scope: scope) }
        return id
    }

    func remove(_ view: UUID) { state.withLock { _ = $0.views.removeValue(forKey: view) } }

    func told(_ view: UUID) -> Told { state.withLock { $0.views[view]?.told ?? Told() } }

    /// What was read so far may be old, though there's nothing new to read yet.
    func invalidate() { state.withLock { $0.version += 1 } }

    /// Tells every view to read again, or with a `change` from the vault, those that show it.
    func fire(_ change: LibraryChange? = nil) {
        let woken = state.withLock { state in
            if change == nil {
                state.version += 1
            } else {
                state.liveVersion += 1
                state.isLive = true
            }
            var woken: [CheckedContinuation<Void, Never>] = []
            for (id, var view) in state.views where change.map(view.scope.shows) ?? true {
                if let change {
                    view.told.seen.changes += 1
                    view.told.brought = view.scope.answer(in: change)
                } else {
                    view.told.seen.asks += 1
                }
                if let waiter = view.waiter, change == nil || waiter.cause == .anything {
                    woken.append(waiter.continuation)
                    view.waiter = nil
                }
                state.views[id] = view
            }
            return woken
        }
        for waiter in woken { waiter.resume() }
    }

    func wentDown() { state.withLock { $0.isLive = false } }

    /// Waits until `view` is told to read again for `cause`, or for `limit`.
    func wait(_ view: UUID, since seen: Seen, for cause: Cause, atMost limit: Duration?) async {
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
                let waits = state.withLock { state in
                    guard let now = state.views[view]?.told.seen, !Task.isCancelled,
                          cause == .asking ? now.asks == seen.asks : now == seen else { return false }
                    state.views[view]?.waiter = (id, cause, waiter)
                    return true
                }
                guard waits else { return waiter.resume() }
                if let limit {
                    Task {
                        try? await Task.sleep(for: limit)
                        self.release(view, id)
                    }
                }
            }
        } onCancel: {
            release(view, id)
        }
    }

    private func release(_ view: UUID, _ id: UUID) {
        let waiter = state.withLock { state -> CheckedContinuation<Void, Never>? in
            guard state.views[view]?.waiter?.id == id else { return nil }
            defer { state.views[view]?.waiter = nil }
            return state.views[view]?.waiter?.continuation
        }
        waiter?.resume()
    }
}

actor WriteQueue {
    private var last: Task<Void, Never>?
    private var endedAt = Date.distantPast

    func run<T: Sendable>(_ write: @escaping @Sendable () async throws -> T) async throws -> T {
        let previous = last
        let task = Task {
            await previous?.value
            return try await write()
        }
        last = Task { _ = try? await task.value }
        defer { endedAt = Date() }
        return try await task.value
    }

    func endedWithin(_ seconds: TimeInterval) -> Bool {
        Date().timeIntervalSince(endedAt) < seconds
    }
}

actor AuthBroadcast {
    private var current = false
    private var listeners: [UUID: AsyncStream<Bool>.Continuation] = [:]

    func set(_ value: Bool) {
        guard value != current else { return }
        current = value
        for listener in listeners.values { listener.yield(value) }
    }

    func add(_ id: UUID, _ listener: AsyncStream<Bool>.Continuation) {
        listeners[id] = listener
        listener.yield(current)
    }

    func remove(_ id: UUID) {
        listeners.removeValue(forKey: id)
    }
}
