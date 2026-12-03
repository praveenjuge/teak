import Foundation

public protocol ConvexCaller: Sendable {
    func query<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T
    func mutation<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T
    func action<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs) async throws -> T
}

public struct ConvexVoid: Decodable, Sendable {
    public init() {}
    public init(from decoder: any Decoder) throws {}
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

/// The backend over the app API: `POST /app/<module>/<name>` runs one of the functions the apps call, with its
/// arguments as the JSON body, signed in with the session's access token. It answers with the function's own
/// result, and a failure as `{ code, error, data }`, where `data` is a function error's own fields.
public struct AppAPI: ConvexCaller {
    /// The session's access token, a fresh one when `forceRefresh`; nil when signed out.
    public typealias TokenProvider = @Sendable (_ forceRefresh: Bool) async throws -> String?

    let baseURL: URL
    let transport: any HTTPTransport
    let token: TokenProvider
    let timeout: TimeInterval

    public init(baseURL: URL, transport: any HTTPTransport = URLSessionTransport(), timeout: TimeInterval = 30,
                token: @escaping TokenProvider) {
        self.baseURL = baseURL
        self.transport = transport
        self.timeout = timeout
        self.token = token
    }

    public func query<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs = [:]) async throws -> T {
        try await call(name, args)
    }

    public func mutation<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs = [:]) async throws -> T {
        try await call(name, args)
    }

    public func action<T: Decodable & Sendable>(_ name: String, _ args: ConvexArgs = [:]) async throws -> T {
        try await call(name, args)
    }

    /// "card/vaultSetup:getVaultSetup" → /app/card/vaultSetup/getVaultSetup
    func url(for name: String) -> URL {
        baseURL.appending(path: "app/" + name.replacingOccurrences(of: ":", with: "/"))
    }

    private func call<T: Decodable>(_ name: String, _ args: ConvexArgs) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await raw(name, args))
    }

    /// The function's result as the JSON it came in, for a caller that compares answers before decoding them.
    public func raw(_ name: String, _ args: ConvexArgs = [:]) async throws -> Data {
        let body = try ConvexValue.object(args).jsonData()
        let sent = try await token(false)
        var (data, response) = try await send(name, body, token: sent)
        // An access token can expire between asking for it and using it.
        if response.statusCode == 401, sent != nil {
            (data, response) = try await send(name, body, token: try await token(true))
        }
        guard data.count <= 8 * 1024 * 1024 else { throw TeakError(message: TeakMessages.genericFailure) }
        guard (200..<300).contains(response.statusCode) else { throw Self.failure(response.statusCode, data) }
        return data.isEmpty ? Data("null".utf8) : data
    }

    private func send(_ name: String, _ body: Data, token: String?) async throws -> (Data, HTTPURLResponse) {
        var request = URLRequest(url: url(for: name), timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = body
        do {
            return try await transport.data(for: request)
        } catch let error as URLError where error.isConnectivity {
            throw TeakError.offline
        }
    }

    /// The app's error for an answer the app API refused.
    static func failure(_ status: Int, _ data: Data) -> TeakError {
        let object = (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) as? [String: Any]
        let code = object?["code"] as? String
        // A function's own error: its code and words, as the function threw them.
        if let fields = object?["data"] as? [String: Any], let dataCode = fields["code"] as? String {
            return TeakError.card(code: dataCode, message: fields["message"] as? String)
        }
        if let message = object?["data"] as? String { return TeakError(message: message) }
        switch (status, code) {
        case (401, _): return TeakError.signedOut
        // A function this backend doesn't have yet, so a caller can fall back to an older one.
        case (404, .some("NOT_FOUND")):
            return TeakError(code: TeakError.missingFunctionCode, message: TeakMessages.genericFailure)
        case (_, .some(TeakError.invalidCursorCode)):
            return TeakError(code: TeakError.invalidCursorCode, message: TeakMessages.genericFailure)
        case (_, .some(TeakError.rateLimited)):
            return TeakError.card(code: code, message: object?["error"] as? String)
        default: return TeakError(code: code, message: TeakMessages.genericFailure)
        }
    }
}
