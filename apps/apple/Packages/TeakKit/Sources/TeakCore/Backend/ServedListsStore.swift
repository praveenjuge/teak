import Foundation

/// Keeps the lists the backend serves beside the app's other shared settings. The app asks for new ones; the
/// Share extension uses whatever it last saved.
public actor ServedListsStore {
    struct Saved: Codable {
        var etag: String?
        var nextCheckAt: Date
        var lists: Data?
    }

    static let path = "client-lists/v1.json"
    static let freshFor: TimeInterval = 6 * 60 * 60
    static let retryAfter: TimeInterval = 15 * 60
    static let maxBytes = 1024 * 1024

    private let config: TeakConfig
    private let transport: any HTTPTransport
    private let use: @Sendable (ServedLists) -> Void
    private var isRefreshing = false

    public init(config: TeakConfig = .current) {
        self.init(config: config, transport: URLSessionTransport(), use: ServedLists.use)
    }

    init(config: TeakConfig, transport: any HTTPTransport, use: @escaping @Sendable (ServedLists) -> Void) {
        self.config = config
        self.transport = transport
        self.use = use
    }

    /// Puts the last lists read into use. Called once as the app or the Share extension starts.
    public static func useSaved(config: TeakConfig = .current) {
        if let lists = savedLists(config: config) { ServedLists.use(lists) }
    }

    static func savedLists(config: TeakConfig) -> ServedLists? {
        saved(config: config)?.lists.flatMap(ServedLists.read)
    }

    /// Asks the backend for its lists when the ones here are old. Nothing waits for it, and a failure leaves
    /// the lists in use as they are.
    public func refresh(now: Date = Date()) async {
        let saved = Self.saved(config: config)
        // A clock set back would otherwise put the next check out of reach.
        if let next = saved?.nextCheckAt, next > now, next <= now.addingTimeInterval(Self.freshFor) { return }
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }

        var request = URLRequest(url: config.apiURL.appending(path: Self.path),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // Only with lists that still read: otherwise "unchanged" would keep the unreadable ones.
        if let etag = saved?.etag, saved?.lists.flatMap(ServedLists.read) != nil {
            request.setValue(etag, forHTTPHeaderField: "If-None-Match")
        }
        var next = saved ?? Saved(nextCheckAt: now)
        next.nextCheckAt = now.addingTimeInterval(Self.retryAfter)
        if let (data, response) = try? await transport.data(for: request) {
            if response.statusCode == 304 {
                next.nextCheckAt = now.addingTimeInterval(Self.freshFor)
            } else if response.statusCode == 200, data.count <= Self.maxBytes, let lists = ServedLists.read(data) {
                next = Saved(etag: response.value(forHTTPHeaderField: "ETag"),
                             nextCheckAt: now.addingTimeInterval(Self.freshFor), lists: data)
                use(lists)
            }
        }
        guard let encoded = try? JSONEncoder().encode(next) else { return }
        TeakServices.sharedDefaults(config: config).set(encoded, forKey: Self.key(config))
    }

    static func saved(config: TeakConfig) -> Saved? {
        TeakServices.sharedDefaults(config: config).data(forKey: key(config))
            .flatMap { try? JSONDecoder().decode(Saved.self, from: $0) }
    }

    private static func key(_ config: TeakConfig) -> String { "teak.served-lists.\(config.apiURL.absoluteString)" }
}
