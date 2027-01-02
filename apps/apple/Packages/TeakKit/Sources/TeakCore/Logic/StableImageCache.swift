import Foundation

/// Keeps images on disk by their address without `exp` and `sig`. Those change every day, and a copy kept under them
/// would be downloaded again each time.
public struct StableImageCache: Sendable {
    private static let lastClearKey = "teak.images.lastClear"

    private let disk: URLCache
    private let session: URLSession
    private let defaultsSuite: String?

    /// - Parameter defaultsSuite: Where the last `clear()` is remembered; the app's own defaults when nil.
    public init(disk: URLCache, session: URLSession, defaultsSuite: String? = nil) {
        self.disk = disk
        self.session = session
        self.defaultsSuite = defaultsSuite
    }

    public func data(for url: URL) async throws -> Data {
        let request = keptRequest(for: url)
        if let kept = disk.cachedResponse(for: request) { return kept.data }
        let (data, response) = try await session.data(from: url)
        // Only a real image is kept: a stored failure would outlive every new signature.
        if let http = response as? HTTPURLResponse {
            guard (200..<300).contains(http.statusCode) else { throw URLError(.badServerResponse) }
            // Nor one asked for before a `clear()` that came while it downloaded.
            if http.value(forHTTPHeaderField: "Cache-Control")?.contains("no-store") != true,
               keptRequest(for: url) == request {
                disk.storeCachedResponse(CachedURLResponse(response: http, data: data), for: request)
            }
        }
        return data
    }

    /// Forgets every image, on the device too. `URLCache` stores in the background, so one kept just before this can
    /// land just after it. New addresses from here on keep it from being used, after a relaunch too.
    public func clear() {
        defaults.set(UUID().uuidString, forKey: Self.lastClearKey)
        disk.removeAllCachedResponses()
    }

    private var defaults: UserDefaults { defaultsSuite.flatMap { UserDefaults(suiteName: $0) } ?? .standard }

    /// What an image is kept under: its stable address, and the last `clear()` once there was one.
    private func keptRequest(for url: URL) -> URLRequest {
        let address = Self.stableAddress(url)
        guard let clear = defaults.string(forKey: Self.lastClearKey) else { return URLRequest(url: address) }
        return URLRequest(url: address.appending(queryItems: [URLQueryItem(name: "teak-clear", value: clear)]))
    }

    /// The address without its signature, or as it is when it isn't signed.
    static func stableAddress(_ url: URL) -> URL {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false), let items = parts.queryItems,
              Set(items.map(\.name)).isSuperset(of: ["exp", "sig"])
        else { return url }
        let kept = items.filter { !["exp", "sig"].contains($0.name) }
        parts.queryItems = kept.isEmpty ? nil : kept
        return parts.url ?? url
    }
}
