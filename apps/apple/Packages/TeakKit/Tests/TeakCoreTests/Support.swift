import Foundation
@testable import TeakCore

final class ScriptedTransport: HTTPTransport, FileUploadTransport, @unchecked Sendable {
    typealias Handler = @Sendable (URLRequest, [String: Any]) async throws -> (Int, Any)

    private let lock = NSLock()
    private var handler: Handler
    private var _requests: [(URLRequest, [String: Any])] = []

    init(_ handler: @escaping Handler) {
        self.handler = handler
    }

    var requests: [(URLRequest, [String: Any])] { lock.withLock { _requests } }
    var count: Int { requests.count }

    func respond(_ handler: @escaping Handler) { lock.withLock { self.handler = handler } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let current = lock.withLock { () -> Handler in
            _requests.append((request, body))
            return handler
        }
        let (status, json) = try await current(request, body)
        let data = try JSONSerialization.data(withJSONObject: json, options: [.fragmentsAllowed])
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    func put(_ file: URL, to url: URL, contentType: String) async throws -> (status: Int, etag: String?) {
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let (data, response) = try await data(for: request)
        _ = data
        return (response.statusCode, "\"etag-1\"")
    }
}

/// A card as `/v1` answers it: every field the contract requires, then `fields`.
func wireCard(_ id: String, type: String = "text", _ fields: [String: Any] = [:]) -> [String: Any] {
    let required: [String: Any] = [
        "id": id, "type": type, "title": id, "content": "", "createdAt": 1, "updatedAt": 1, "aiTags": [String](),
        "tags": [String](), "isArchived": false, "isFavorited": false, "appUrl": "https://app.teakvault.com/cards/\(id)",
    ]
    return required.merging(fields) { _, field in field }
}

/// Reads `json` as `/v1` answers it, through the generated model.
func wire<Answer: Decodable>(_ type: Answer.Type, _ json: [String: Any]) throws -> Answer {
    try JSONDecoder().decode(Answer.self, from: JSONSerialization.data(withJSONObject: json))
}

/// The `/v1` route a request calls: `GET https://api.example.test/v1/trash/count` → "GET v1/trash/count".
/// Empty for a request outside `/v1`, such as a file upload.
func route(_ request: URLRequest) -> String {
    let path = request.url?.path() ?? ""
    guard let start = path.range(of: "/v1/") else { return "" }
    return (request.httpMethod ?? "GET") + " " + path[path.index(after: start.lowerBound)...]
}

final class MemoryStorage: SessionStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Data?
    var failReads = false

    init(_ value: Data? = nil) { self.value = value }

    func load() throws -> Data? {
        try lock.withLock {
            if failReads { throw KeychainError(status: errSecInteractionNotAllowed) }
            return value
        }
    }

    func save(_ data: Data) throws { lock.withLock { value = data } }
    func clear() throws { lock.withLock { value = nil } }

    var json: [String: Any]? {
        lock.withLock { value.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
    }
}

actor Gate {
    private var open = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var arrivals = 0
    private var arrivalWaiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        arrive()
        if open { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func arrive() {
        arrivals += 1
        arrivalWaiters.forEach { $0.resume() }
        arrivalWaiters = []
    }

    func arrived() async {
        if arrivals > 0 { return }
        await withCheckedContinuation { arrivalWaiters.append($0) }
    }

    func release() {
        open = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}

final class ScriptedActivity: BackgroundActivity, @unchecked Sendable {
    private let mutex = NSLock()
    private let granted: Bool
    private let lockDirectory: URL?
    private var expiry: (@Sendable () -> Void)?
    private var _lockedAtEnd: [Bool] = []

    init(granted: Bool = true, watching lockDirectory: URL? = nil) {
        self.granted = granted
        self.lockDirectory = lockDirectory
    }

    var lockedAtEnd: [Bool] { mutex.withLock { _lockedAtEnd } }

    func begin(reason: String, onExpiry: @escaping @Sendable () -> Void) async -> (@Sendable () -> Void)? {
        guard granted else { return nil }
        mutex.withLock { expiry = onExpiry }
        return { [self] in
            let locked = lockDirectory.map(Fixture.isLocked) ?? false
            mutex.withLock {
                expiry = nil
                _lockedAtEnd.append(locked)
            }
        }
    }

    /// Calls the expiry handler on another thread, as iOS does. The process is
    /// suspended once it returns.
    func expire() async {
        let handler = mutex.withLock { expiry }
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                handler?()
                continuation.resume()
            }
        }
    }
}

enum Fixture {
    static let clientId = "client_TEST"

    static func tempDirectory() -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: "teak-tests-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static let probe = NSLock()

    /// Checks by taking the lock for a moment, so two checks at once would see each
    /// other: a test's own check races the one `ScriptedActivity` makes as it ends.
    static func isLocked(_ directory: URL) -> Bool {
        probe.withLock {
            let path = directory.appending(path: "workos-session.test.lock").path
            let descriptor = open(path, O_CREAT | O_RDWR | O_CLOEXEC, S_IRUSR | S_IWUSR)
            defer { close(descriptor) }
            guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { return true }
            flock(descriptor, LOCK_UN)
            return false
        }
    }

    static func token(sub: String = "user_ONE", sid: String = "session_ONE", expiry: Date, issued: Date? = nil) -> String {
        var claims: [String: Any] = [
            "iss": "https://api.workos.com/user_management/\(clientId)",
            "sub": sub, "sid": sid, "exp": Int(expiry.timeIntervalSince1970),
        ]
        if let issued { claims["iat"] = Int(issued.timeIntervalSince1970) }
        let json = (try? JSONSerialization.data(withJSONObject: claims)) ?? Data()
        let payload = json.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "header.\(payload).signature-\(UUID().uuidString.prefix(6))"
    }

    static func response(refresh: String = "refresh-1", expiry: Date = Date().addingTimeInterval(120),
                         issued: Date? = nil, sub: String = "user_ONE", sid: String = "session_ONE",
                         vault: String? = "permanent-vault") -> [String: Any] {
        [
            "access_token": token(sub: sub, sid: sid, expiry: expiry, issued: issued),
            "refresh_token": refresh,
            "user": [
                "id": sub, "email": "hello@example.com", "email_verified": true,
                "external_id": vault as Any, "first_name": "Praveen", "last_name": "Juge",
            ],
            "oauth_tokens": ["access_token": "unneeded-provider-token"],
        ]
    }

    static func stored(refresh: String = "old", expiry: Date = Date().addingTimeInterval(-1)) -> Data {
        let response = response(refresh: refresh, expiry: expiry)
        let user = response["user"] as? [String: Any] ?? [:]
        let record: [String: Any] = [
            "clientId": clientId,
            "access_token": response["access_token"]!,
            "refresh_token": refresh,
            "user": user.filter { $0.key != "oauth_tokens" },
        ]
        return (try? JSONSerialization.data(withJSONObject: record)) ?? Data()
    }
}

/// The repository's root, found from this file: `swift test` runs from the checkout.
let repositoryRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent() // TeakCoreTests
    .deletingLastPathComponent() // Tests
    .deletingLastPathComponent() // TeakKit
    .deletingLastPathComponent() // Packages
    .deletingLastPathComponent() // apple
    .deletingLastPathComponent() // apps
    .deletingLastPathComponent()

/// A fixture value: a flag, a word or a list of words.
enum FixtureValue: Decodable, Equatable, Sendable {
    case bool(Bool)
    case string(String)
    case strings([String])

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let flag = try? container.decode(Bool.self) {
            self = .bool(flag)
        } else if let word = try? container.decode(String.self) {
            self = .string(word)
        } else {
            self = .strings(try container.decode([String].self))
        }
    }
}

/// Test cases the TypeScript tests in `packages/shared/__tests__/` and
/// Android's `core:model` tests read too, so every port runs the same rows.
enum Fixtures {
    static func load<T: Decodable>(_ name: String, as type: T.Type = T.self) -> T {
        let url = repositoryRoot.appending(path: "packages/shared/__tests__/fixtures/\(name).json")
        do {
            return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
        } catch {
            preconditionFailure("Can't read the \(name) fixture at \(url.path): \(error)")
        }
    }
}
