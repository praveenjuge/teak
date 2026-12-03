import Foundation

public struct TeakConfig: Sendable {
    public let convexURL: URL
    /// Where the app API answers: Teak's edge proxy in release builds, which routes each account to its
    /// backend, or the deployment's HTTP origin.
    public let appAPIURL: URL
    public let webURL: URL
    public let workosURL: URL
    public let appGroup: String
    public let keychainAccessGroup: String?
    public let posthogToken: String?
    public let environment: String
    public let version: String
    public let build: String

    public init(convexURL: URL, appAPIURL: URL? = nil, webURL: URL, workosURL: URL = TeakConfig.hostedWorkOS,
                appGroup: String, keychainAccessGroup: String?, posthogToken: String?, environment: String,
                version: String = "0", build: String = "0") {
        self.convexURL = convexURL
        self.appAPIURL = appAPIURL ?? Self.appAPIOrigin(for: convexURL)
        self.webURL = webURL
        self.workosURL = workosURL
        self.appGroup = appGroup
        self.keychainAccessGroup = keychainAccessGroup
        self.posthogToken = posthogToken
        self.environment = environment
        self.version = version
        self.build = build
    }

    public static let current = TeakConfig(bundle: .main)
    public static let hostedWorkOS = URL(string: "https://api.workos.com")!
    /// Teak's edge proxy: release builds call the app API here (`TEAK_APP_API_URL`), on a domain Teak owns,
    /// so moving an account to another backend needs no app update.
    public static let edgeAPIURL = URL(string: "https://teakvault.com/api")!
    /// Teak on the App Store, for iPhone, iPad and Mac.
    public static let appStoreURL = URL(string: "https://apps.apple.com/app/id6756574989")!

    public init(bundle: Bundle, environment overrides: [String: String] = ProcessInfo.processInfo.environment) {
        func value(_ key: String) -> String? {
            #if DEBUG
            if let override = overrides[key], !override.isEmpty { return override }
            #endif
            guard let raw = bundle.object(forInfoDictionaryKey: key) as? String,
                  !raw.isEmpty, !raw.hasPrefix("$(") else { return nil }
            return raw
        }
        guard let convex = value("TeakConvexURL").flatMap(Self.trustedConvexOrigin) else {
            fatalError("TeakConvexURL is missing or not a trusted Convex origin")
        }
        convexURL = convex
        appAPIURL = value("TeakAppAPIURL").flatMap(Self.trustedAppAPIURL) ?? Self.appAPIOrigin(for: convex)
        webURL = value("TeakWebURL").flatMap(URL.init(string:)) ?? URL(string: "https://app.teakvault.com")!
        workosURL = value("TeakWorkOSURL").flatMap(Self.trustedWorkOSOrigin) ?? Self.hostedWorkOS
        appGroup = value("TeakAppGroup") ?? "group.com.praveenjuge.teak"
        keychainAccessGroup = value("TeakKeychainAccessGroup")
        posthogToken = value("TeakPostHogToken")
        environment = value("TeakEnvironment") ?? "production"
        version = value("CFBundleShortVersionString") ?? "0"
        build = value("CFBundleVersion") ?? "0"
    }

    public var isProduction: Bool { environment == "production" }

    /// The web app's Plan page, where upgrading and managing Pro happen.
    public var planURL: URL { webURL.appending(path: "settings/plan") }

    public var sharedContainer: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
    }

    static func trustedWorkOSOrigin(_ value: String) -> URL? {
        guard let url = URL(string: value), let host = url.host()?.lowercased() else { return nil }
        if url.scheme == "https", host == "api.workos.com" { return hostedWorkOS }
        #if DEBUG
        if ["http", "https"].contains(url.scheme ?? ""), ["localhost", "127.0.0.1"].contains(host) { return url }
        #endif
        return nil
    }

    /// The deployment's HTTP origin beside its `.convex.cloud` one: `.convex.site`, or the next port on a
    /// local backend, as Convex serves them.
    static func appAPIOrigin(for convexURL: URL) -> URL {
        guard var components = URLComponents(url: convexURL, resolvingAgainstBaseURL: false),
              let host = components.host else { return convexURL }
        if host.hasSuffix(".convex.cloud") {
            components.host = String(host.dropLast(".convex.cloud".count)) + ".convex.site"
        } else if let port = components.port {
            components.port = port + 1
        }
        return components.url ?? convexURL
    }

    /// Teak's edge proxy, a deployment's `.convex.site` origin, or (debug builds) the local stack's
    /// backend or edge proxy (`/api`); anything else is ignored.
    static func trustedAppAPIURL(_ value: String) -> URL? {
        guard let components = URLComponents(string: value), let host = components.host?.lowercased(),
              let scheme = components.scheme?.lowercased(),
              components.user == nil, components.password == nil, components.query == nil,
              components.fragment == nil
        else { return nil }
        let path = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        let origin = "\(scheme)://\(host)\(components.port.map { ":\($0)" } ?? "")"
        if "\(origin)\(path)" == edgeAPIURL.absoluteString { return edgeAPIURL }
        if scheme == "https", components.port == nil, path.isEmpty,
           host.wholeMatch(of: /[a-z0-9][a-z0-9-]*\.convex\.site/) != nil {
            return URL(string: origin)
        }
        #if DEBUG
        if ["http", "https"].contains(scheme), ["localhost", "127.0.0.1", "[::1]"].contains(host),
           ["", "/api"].contains(path) {
            return URL(string: origin + path)
        }
        #endif
        return nil
    }

    static func trustedConvexOrigin(_ value: String) -> URL? {
        guard let components = URLComponents(string: value), let host = components.host?.lowercased(),
              let scheme = components.scheme?.lowercased(),
              components.user == nil, components.password == nil, components.query == nil,
              components.fragment == nil, ["", "/"].contains(components.path)
        else { return nil }
        let origin = "\(scheme)://\(host)\(components.port.map { ":\($0)" } ?? "")"
        if scheme == "https", components.port == nil, host.wholeMatch(of: /[a-z0-9][a-z0-9-]*\.convex\.cloud/) != nil {
            return URL(string: origin)
        }
        #if DEBUG
        if ["http", "https"].contains(scheme), ["localhost", "127.0.0.1", "[::1]"].contains(host) {
            return URL(string: origin)
        }
        #endif
        return nil
    }
}
