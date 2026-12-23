import Foundation
import os

public enum AuthOutcome: Sendable {
    case authenticated
    case noSession
}

/// The signed-in app's backend, over `/v1`. Nothing is pushed: a live view (`subscribe`) reads when it starts,
/// again whenever the app comes back (`refresh`) and after every write, every few seconds for a while after a
/// write, and every few seconds while what it shows is still being worked on (a card being processed, a job
/// running, a summary being rebuilt). Writes go out one at a time, in the order they were made.
public final class TeakBackend: TeakCaller, @unchecked Sendable {
    /// How often a live view reads while there's work to watch.
    public static let pollInterval: Duration = .milliseconds(2500)
    /// How long after a write every live view keeps reading.
    public static let afterWriteWindow: TimeInterval = 20

    let api: TeakAPI
    let session: TeakSession
    private let pollInterval: Duration
    private let signal = RefreshSignal()
    private let writes = WriteQueue()
    private let auth = AuthBroadcast()

    public convenience init(config: TeakConfig, session: TeakSession) {
        self.init(apiURL: config.apiURL, session: session, bootstrap: TeakServices.bootstrap(config: config, session: session))
    }

    public init(apiURL: URL, session: TeakSession, transport: any HTTPTransport = URLSessionTransport(),
                pollInterval: Duration = TeakBackend.pollInterval, bootstrap: TeakAPI.Bootstrap? = nil) {
        self.session = session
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
        subscribe { [api] in
            let data = try await api.raw(request)
            return LiveRead(key: data, working: WorkInProgress.holds(data)) { try request.decode(data) }
        }
    }

    func subscribe<Key, T>(_ read: @escaping @Sendable () async throws -> LiveRead<Key, T>)
        -> AsyncThrowingStream<T, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task { [signal, writes, pollInterval] in
                var last: Key?
                while !Task.isCancelled {
                    let seen = signal.generation
                    var working = false
                    do {
                        let answer = try await read()
                        working = answer.working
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
                    let recentWrite = await writes.endedWithin(Self.afterWriteWindow)
                    await signal.wait(since: seen, atMost: working || recentWrite ? pollInterval : nil)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Changes when a write starts and when live views are asked to read again: an answer read before then may
    /// be old.
    var dataVersion: Int { signal.version }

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
    let value: @Sendable () throws -> Value
}

final class RefreshSignal: Sendable {
    private struct State {
        var generation = 0
        var version = 0
        var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]
    }

    private let state = OSAllocatedUnfairLock(initialState: State())

    var generation: Int { state.withLock { $0.generation } }

    var version: Int { state.withLock { $0.version } }

    /// What was read so far may be old, though there's nothing new to read yet.
    func invalidate() { state.withLock { $0.version += 1 } }

    func fire() {
        let woken = state.withLock { state in
            state.generation += 1
            state.version += 1
            defer { state.waiters = [:] }
            return state.waiters
        }
        for waiter in woken.values { waiter.resume() }
    }

    func wait(since seen: Int, atMost limit: Duration?) async {
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
                let waits = state.withLock { state in
                    guard state.generation == seen, !Task.isCancelled else { return false }
                    state.waiters[id] = waiter
                    return true
                }
                guard waits else { return waiter.resume() }
                if let limit {
                    Task {
                        try? await Task.sleep(for: limit)
                        self.release(id)
                    }
                }
            }
        } onCancel: {
            release(id)
        }
    }

    private func release(_ id: UUID) {
        state.withLock { $0.waiters.removeValue(forKey: id) }?.resume()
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
