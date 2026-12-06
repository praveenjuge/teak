import Foundation

public struct TeakConfig: Sendable {
    /// Where the app API answers: Teak's edge proxy in release builds, which routes each account to its
    /// backend, or the local stack in debug builds.
    public let appAPIURL: URL
    public let webURL: URL
    public let workosURL: URL
    public let appGroup: String
    public let keychainAccessGroup: String?
    public let posthogToken: String?
    public let environment: String
    public let version: String
    public let build: String

    public init(appAPIURL: URL, webURL: URL, workosURL: URL = TeakConfig.hostedWorkOS,
                appGroup: String, keychainAccessGroup: String?, posthogToken: String?, environment: String,
                version: String = "0", build: String = "0") {
        self.appAPIURL = appAPIURL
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
        guard let api = value("TeakAppAPIURL").flatMap(Self.trustedAppAPIURL) else {
            fatalError("TeakAppAPIURL is missing or not a trusted app API URL")
        }
        appAPIURL = api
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

    /// Teak's edge proxy, or (debug builds) the local stack's backend or edge proxy (`/api`); anything
    /// else is ignored.
    static func trustedAppAPIURL(_ value: String) -> URL? {
        guard let components = URLComponents(string: value), let host = components.host?.lowercased(),
              let scheme = components.scheme?.lowercased(),
              components.user == nil, components.password == nil, components.query == nil,
              components.fragment == nil
        else { return nil }
        let path = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        let origin = "\(scheme)://\(host)\(components.port.map { ":\($0)" } ?? "")"
        if "\(origin)\(path)" == edgeAPIURL.absoluteString { return edgeAPIURL }
        #if DEBUG
        if ["http", "https"].contains(scheme), ["localhost", "127.0.0.1", "[::1]"].contains(host),
           ["", "/api"].contains(path) {
            return URL(string: origin + path)
        }
        #endif
        return nil
    }
}
