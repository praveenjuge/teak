import Foundation

public enum TeakServices {
    public static func session(config: TeakConfig = .current, resuming: Bool = false) -> TeakSession {
        let storage = KeychainSessionStorage(environment: config.environment, accessGroup: config.keychainAccessGroup)
        let directory = config.sharedContainer ?? FileManager.default.temporaryDirectory
        let bootstrap = UserBootstrap(apiURL: config.apiURL)
        return TeakSession(storage: storage, lock: FileCredentialLock(directory: directory, environment: config.environment),
                           workosURL: config.workosURL, resuming: resuming,
                           bootstrap: { try await bootstrap.ensureUser(accessToken: $0, authMethod: $1) })
    }

    /// The API as Shortcuts and the extensions call it, outside `TeakBackend`; the Share extension names
    /// itself with `client`.
    public static func http(config: TeakConfig = .current, session: TeakSession,
                            client: String = TeakAPI.appClient) -> TeakAPI {
        TeakAPI(baseURL: config.apiURL, client: client, bootstrap: bootstrap(config: config, session: session)) {
            forceRefresh in
            guard let token = try await session.accessToken(forceRefresh: forceRefresh) else { throw TeakError.signedOut }
            return token
        }
    }

    /// Makes the signed-in person's Teak account when a call finds it has none yet.
    public static func bootstrap(config: TeakConfig = .current, session: TeakSession) -> TeakAPI.Bootstrap {
        let bootstrap = UserBootstrap(apiURL: config.apiURL)
        return {
            guard let token = try await session.accessToken() else { throw TeakError.signedOut }
            try await bootstrap.ensureUser(accessToken: token)
        }
    }

    public static func sharedDefaults(config: TeakConfig = .current) -> UserDefaults {
        UserDefaults(suiteName: config.appGroup) ?? .standard
    }

    /// Where the app keeps the last sign-in settings it read from this backend.
    public static func authModeCacheKey(config: TeakConfig = .current) -> String {
        "teak.auth-mode.\(config.apiURL.absoluteString)"
    }

    /// The last auth mode the app read, for code that runs without a live connection to it.
    public static func cachedAuthMode(config: TeakConfig = .current) -> AuthMode? {
        guard let data = sharedDefaults(config: config).data(forKey: authModeCacheKey(config: config)),
              data.count <= 4096 else { return nil }
        return try? AuthMode.parse(data)
    }

    /// True when the last auth mode read says this version is too old to write.
    public static func requiresUpdate(config: TeakConfig = .current) -> Bool {
        cachedAuthMode(config: config)?.requiresUpdate(appVersion: config.version) ?? false
    }

    /// Throws the "Update Teak" message when the cached minimum says this version is too old to write.
    public static func requireCurrentVersion(config: TeakConfig = .current) throws {
        if requiresUpdate(config: config) { throw updateRequiredError }
    }

    /// Asks the server for its minimum version first, since the cached one can be stale or missing when the
    /// app hasn't run, and caches the answer for the app and the extensions. Without an answer (offline), the
    /// cached minimum decides. Shortcuts and the extensions call it before saving.
    public static func requireCurrentVersion(using api: some TeakCaller, config: TeakConfig = .current) async throws {
        guard let mode = try? await api.send(V1.authConfig) else {
            return try requireCurrentVersion(config: config)
        }
        if let data = try? JSONEncoder().encode(mode), (try? AuthMode.parse(data)) != nil {
            sharedDefaults(config: config).set(data, forKey: authModeCacheKey(config: config))
        }
        if mode.requiresUpdate(appVersion: config.version) { throw updateRequiredError }
    }

    static var updateRequiredError: TeakError { TeakError(message: tr("native.app.updateRequired.message")) }
}
