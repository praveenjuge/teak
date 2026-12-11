import Foundation

/// An answer with nothing in it, such as a `204`.
public struct NoContent: Decodable, Sendable {
    public init() {}
    public init(from decoder: any Decoder) throws {}
}

/// A URL query: each name with its values, in order. A repeated parameter (`type=image&type=link`) has several.
public struct QueryParams: Hashable, Sendable, ExpressibleByDictionaryLiteral {
    public private(set) var values: [String: [String]]

    public init(_ values: [String: [String]] = [:]) {
        self.values = values.filter { !$0.value.isEmpty }
    }

    public init(dictionaryLiteral elements: (String, String)...) {
        self.init(Dictionary(elements.map { ($0.0, [$0.1]) }, uniquingKeysWith: { _, last in last }))
    }

    /// The parameter's first value; setting nil removes it.
    public subscript(name: String) -> String? {
        get { values[name]?.first }
        set { values[name] = newValue.map { [$0] } }
    }

    /// Every value of a repeated parameter; an empty list removes it.
    public subscript(all name: String) -> [String] {
        get { values[name] ?? [] }
        set { values[name] = newValue.isEmpty ? nil : newValue }
    }

    /// A generated request's query items, each repeated name keeping its values in order.
    public init(_ items: [V1Wire.QueryItem]) {
        self.init(Dictionary(grouping: items, by: \.name).mapValues { $0.map(\.value) })
    }

    /// This query with `other`'s parameters too; a name in both takes `other`'s values.
    public func adding(_ other: QueryParams) -> QueryParams {
        QueryParams(values.merging(other.values) { _, theirs in theirs })
    }

    public var isEmpty: Bool { values.isEmpty }

    /// The query items, by name, so the same query always reads the same.
    public var items: [URLQueryItem] {
        values.keys.sorted().flatMap { name in values[name, default: []].map { URLQueryItem(name: name, value: $0) } }
    }
}

/// One `/v1` operation, ready to send: its method, path, query and JSON body, and how to read its answer.
public struct APIRequest<Value: Sendable>: Sendable, Equatable {
    public let method: String
    /// The path under the API's base, such as `v1/cards/abc`.
    public let path: String
    public let query: QueryParams
    public let body: JSONValue?
    /// A `404` reads as `null`, for a value that may be gone.
    let notFoundIsNull: Bool
    /// A write that changes nothing a view shows leaves them as they are.
    var refreshesViews = true
    let decode: @Sendable (Data) throws -> Value

    init(_ method: String, _ path: String, query: QueryParams = [:], body: JSONValue? = nil,
         notFoundIsNull: Bool = false, decode: @escaping @Sendable (Data) throws -> Value) {
        self.method = method
        self.path = path
        self.query = query
        self.body = body
        self.notFoundIsNull = notFoundIsNull
        self.decode = decode
    }

    /// Reads only: it can run beside writes and doesn't make live views read again.
    public var isRead: Bool { method == "GET" }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.method == rhs.method && lhs.path == rhs.path && lhs.query == rhs.query && lhs.body == rhs.body
    }

    /// The same request, read through `transform` instead.
    func map<Other: Sendable>(_ transform: @escaping @Sendable (Value) throws -> Other) -> APIRequest<Other> {
        let decode = self.decode
        return APIRequest<Other>(method, path, query: query, body: body, notFoundIsNull: notFoundIsNull) {
            try transform(try decode($0))
        }
    }
}

extension APIRequest where Value: Decodable {
    /// A request whose answer reads as `Value`.
    init(_ method: String, _ path: String, query: QueryParams = [:], body: JSONValue? = nil,
         notFoundIsNull: Bool = false) {
        self.init(method, path, query: query, body: body, notFoundIsNull: notFoundIsNull) {
            try JSONDecoder().decode(Value.self, from: $0)
        }
    }
}

/// Sends `/v1` requests: the API client itself, or the signed-in backend that orders its writes.
public protocol TeakCaller: Sendable {
    func send<Value>(_ request: APIRequest<Value>) async throws -> Value
}

public protocol HTTPTransport: Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionTransport: HTTPTransport {
    let session: URLSession

    public init(session: URLSession = URLSession(configuration: .ephemeral)) {
        self.session = session
    }

    public func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http)
    }
}

/// The public API, `/v1`, as a Teak app calls it: signed in with the session's AuthKit access token, naming
/// itself in `Teak-Client`. A refusal comes back as `{ code, error }`. A new account has no Teak account until
/// `POST /v1/me/bootstrap` makes one; until then every call answers `403 ACCOUNT_UNAVAILABLE` with
/// `reason: "missing_mapping"`, so the client bootstraps and tries once more.
public struct TeakAPI: TeakCaller {
    /// The session's access token, a fresh one when `forceRefresh`; nil when signed out.
    public typealias TokenProvider = @Sendable (_ forceRefresh: Bool) async throws -> String?
    /// Makes the signed-in person's Teak account.
    public typealias Bootstrap = @Sendable () async throws -> Void

    /// What the iPhone, iPad and Mac app sends as `Teak-Client`.
    public static let appClient = "apple"
    /// What the Share extension sends, so its saves are credited to it.
    public static let shareClient = "share_intent"

    let baseURL: URL
    let transport: any HTTPTransport
    let token: TokenProvider
    let timeout: TimeInterval
    let client: String
    let bootstrap: Bootstrap?

    public init(baseURL: URL, transport: any HTTPTransport = URLSessionTransport(), timeout: TimeInterval = 30,
                client: String = TeakAPI.appClient, bootstrap: Bootstrap? = nil, token: @escaping TokenProvider) {
        self.baseURL = baseURL
        self.transport = transport
        self.timeout = timeout
        self.client = client
        self.bootstrap = bootstrap
        self.token = token
    }

    public func send<Value>(_ request: APIRequest<Value>) async throws -> Value {
        try request.decode(try await raw(request))
    }

    /// The answer as the JSON it came in (`null` for no content), for a caller that compares answers before
    /// reading them.
    public func raw<Value>(_ request: APIRequest<Value>) async throws -> Data {
        let sent = try await token(false)
        var (data, response) = try await transmit(request, token: sent)
        // An access token can expire between asking for it and using it.
        if response.statusCode == 401, sent != nil {
            (data, response) = try await transmit(request, token: try await token(true))
        }
        if let bootstrap, Self.needsBootstrap(response.statusCode, data) {
            try await bootstrap()
            (data, response) = try await transmit(request, token: try await token(false))
        }
        guard data.count <= 8 * 1024 * 1024 else { throw TeakError(message: TeakMessages.genericFailure) }
        if response.statusCode == 404, request.notFoundIsNull { return Data("null".utf8) }
        guard (200..<300).contains(response.statusCode) else { throw Self.failure(response.statusCode, data) }
        return data.isEmpty || response.statusCode == 204 ? Data("null".utf8) : data
    }

    func url<Value>(for request: APIRequest<Value>) -> URL {
        // The path's ids are percent-encoded already, so it goes in as written.
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { return baseURL }
        let base = components.percentEncodedPath.hasSuffix("/") ? components.percentEncodedPath
            : components.percentEncodedPath + "/"
        components.percentEncodedPath = base + request.path
        guard !request.query.isEmpty else { return components.url ?? baseURL }
        components.queryItems = request.query.items
        // `+` reads as a space in a query; send it escaped.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.url ?? baseURL
    }

    private func transmit<Value>(_ request: APIRequest<Value>, token: String?) async throws -> (Data, HTTPURLResponse) {
        var urlRequest = URLRequest(url: url(for: request), timeoutInterval: timeout)
        urlRequest.httpMethod = request.method
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue(client, forHTTPHeaderField: "Teak-Client")
        if let token { urlRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body = request.body {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
            urlRequest.httpBody = try body.jsonData()
        }
        do {
            return try await transport.data(for: urlRequest)
        } catch let error as URLError where error.isConnectivity {
            throw TeakError.offline
        }
    }

    private static func errorBody(_ data: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) as? [String: Any]
    }

    /// The session's WorkOS user has no Teak account yet.
    static func needsBootstrap(_ status: Int, _ data: Data) -> Bool {
        guard status == 403, let body = errorBody(data) else { return false }
        return body["code"] as? String == "ACCOUNT_UNAVAILABLE" && body["reason"] as? String == "missing_mapping"
    }

    /// The app's error for an answer `/v1` refused: a code the app words itself in the app's language,
    /// otherwise the server's own words for a refusal of the request, and the general message for a failure.
    static func failure(_ status: Int, _ data: Data) -> TeakError {
        let body = errorBody(data)
        let code = body?["code"] as? String
        let message = body?["error"] as? String
        switch (status, code) {
        case (401, _): return TeakError.signedOut
        case (_, "INVALID_CURSOR"):
            return TeakError(code: TeakError.invalidCursorCode, message: TeakMessages.genericFailure)
        case (400..<500, _): return TeakError.card(code: code, message: message)
        default: return TeakError(code: code, message: TeakMessages.genericFailure)
        }
    }
}
