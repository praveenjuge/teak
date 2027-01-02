import Foundation
import Synchronization

/// Keeps images on disk by their address without `exp` and `sig`. Those change every day, and a copy kept under them
/// would be downloaded again each time.
public final class StableImageCache: Sendable {
    private static let clearKey = "clear"

    private let disk: URLCache
    private let session: URLSession
    /// Names the last `clear()` since launch. Every image kept after it carries the name.
    private let lastClear = Mutex<String?>(nil)

    public init(disk: URLCache, session: URLSession) {
        self.disk = disk
        self.session = session
    }

    public func data(for url: URL) async throws -> Data {
        let request = URLRequest(url: Self.stableAddress(url))
        let clear = lastClear.withLock { $0 }
        if let kept = disk.cachedResponse(for: request), clear == nil || kept.userInfo?[Self.clearKey] as? String == clear {
            return kept.data
        }
        let (data, response) = try await session.data(from: url)
        // Only a real image is kept: a stored failure would outlive every new signature.
        if let http = response as? HTTPURLResponse {
            guard (200..<300).contains(http.statusCode) else { throw URLError(.badServerResponse) }
            // Nor one asked for before a `clear()` that came while it downloaded.
            if http.value(forHTTPHeaderField: "Cache-Control")?.contains("no-store") != true,
               lastClear.withLock({ $0 }) == clear {
                disk.storeCachedResponse(CachedURLResponse(response: http, data: data,
                                                           userInfo: clear.map { [Self.clearKey: $0] },
                                                           storagePolicy: .allowed), for: request)
            }
        }
        return data
    }

    /// Forgets every image, on the device too. `URLCache` stores in the background, so one kept just before this can
    /// land just after it: without the new name, it isn't used.
    public func clear() {
        lastClear.withLock { $0 = UUID().uuidString }
        disk.removeAllCachedResponses()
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
