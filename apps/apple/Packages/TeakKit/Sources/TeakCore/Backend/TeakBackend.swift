import Foundation

public enum ConvexAuthOutcome: Sendable {
    case authenticated
    case noSession
}

/// The signed-in app's backend, over the app API. Nothing is pushed: a live view (`subscribe`) reads when it
/// starts, again whenever the app comes back (`refresh`) and after every call, every few seconds for a while
/// after a write, and every few seconds while what it shows is still being worked on (a card being processed,
/// a job running, a summary being rebuilt). Writes go out one at a time, in the order they were made.
public final class TeakBackend: ConvexCaller, @unchecked Sendable {
    /// How often a live view reads while there's work to watch.
    public static let pollInterval: Duration = .milliseconds(2500)
    /// How long after a write every live view keeps reading.
    public static let afterWriteWindow: TimeInterval = 20

    // Calls that only read: they make live views read once more (a search ranking they stored), but start no
    // window of reading after them.
    static let readOnlyCalls: Set<String> = ["search/semanticActions:requestSemanticResults"]

    let api: AppAPI
    let session: TeakSession
    private let pollInterval: Duration
    private let signal = RefreshSignal()
    private let writes = WriteQueue()
    private let auth = AuthBroadcast()

    public convenience init(config: TeakConfig, session: TeakSession) {
        self.init(appAPIURL: config.appAPIURL, session: session)
    }

    public init(appAPIURL: URL, session: TeakSession, transport: any HTTPTransport = URLSessionTransport(),
                pollInterval: Duration = TeakBackend.pollInterval) {
        self.session = session
        self.pollInterval = pollInterval
        api = AppAPI(baseURL: appAPIURL, transport: transport) { forceRefresh in
            guard let token = try await session.accessToken(forceRefresh: forceRefresh) else { throw TeakError.signedOut }
            return token
        }
    }

    /// Whether the stored session can sign calls in.
    @discardableResult
    public func authenticate() async throws -> ConvexAuthOutcome {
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
        Task { await signal.fire() }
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
    public func subscribe<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs = [:],
                                                   as type: T.Type = T.self) -> AsyncThrowingStream<T, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task { [api, signal, writes, pollInterval] in
                var last: Data?
                while !Task.isCancelled {
                    let seen = await signal.generation
                    var working = false
                    do {
                        let data = try await api.raw(name, args)
                        working = WorkInProgress.holds(data)
                        if data != last {
                            continuation.yield(try JSONDecoder().decode(T.self, from: data))
                            last = data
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

    public func subscribe<T: Decodable & Sendable>(_ function: ConvexFunction<T>, _ args: ConvexArgs = [:]) -> AsyncThrowingStream<T, any Error> {
        subscribe(function.name, args, as: T.self)
    }

    public func query<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T {
        try await api.query(name, args)
    }

    public func mutation<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T {
        try await call(name, args)
    }

    public func action<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T {
        if Self.readOnlyCalls.contains(name) {
            defer { refresh() }
            return try await api.action(name, args)
        }
        return try await call(name, args)
    }

    /// A write: after the ones before it, then every live view reads again.
    private func call<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T {
        defer { refresh() }
        return try await writes.run { [api] in try await api.mutation(name, args) }
    }
}

/// Wakes the live views that wait on it.
actor RefreshSignal {
    private(set) var generation = 0
    private var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    func fire() {
        generation += 1
        let woken = waiters
        waiters = [:]
        for waiter in woken.values { waiter.resume() }
    }

    /// Returns once fired after `seen`, after `atMost` when given, or when the task is cancelled. The wait is
    /// registered before anything can release it, since this actor runs one step at a time.
    func wait(since seen: Int, atMost limit: Duration?) async {
        guard generation == seen else { return }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
                waiters[id] = waiter
                if let limit {
                    Task {
                        try? await Task.sleep(for: limit)
                        self.release(id)
                    }
                }
            }
        } onCancel: {
            Task { await self.release(id) }
        }
    }

    private func release(_ id: UUID) {
        waiters.removeValue(forKey: id)?.resume()
    }
}

/// Runs writes one at a time, in the order they were made. Each request gives up after the API's timeout, so
/// one that never answers fails before the next goes, and no two overlap.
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

/// Tells each listener whether calls are signed in, and each new one the current answer.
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
