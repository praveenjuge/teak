import AuthenticationServices
import Foundation
import Network
import Observation
import Security
import SwiftUI
import TeakCore

enum AppPhase: Equatable {
    case updateRequired
    case loading
    case offline
    case failed(String)
    case signedOut
    case signedIn
}

@MainActor @Observable
final class AppModel {
    let config: TeakConfig
    let session: TeakSession
    let backend: TeakBackend
    let spotlight: SpotlightIndexer
    let favoritesWidget: FavoritesWidgetWriter
    let firstPage = FirstPageStore()

    private(set) var authMode: AuthMode?
    private(set) var user: SessionUser?
    private(set) var sessionLoaded: Bool
    private(set) var isOnline = true { didSet { if isOnline != oldValue { followLibrary() } } }
    private(set) var isBackendAuthenticated = false { didSet { if isBackendAuthenticated != oldValue { followLibrary() } } }
    private(set) var configurationError: String?
    private(set) var keychainUnavailable = false
    /// The keychain failed for a reason other than the device being locked, which waiting won't fix.
    private(set) var keychainFailed = false

    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var authenticateTask: Task<Void, Never>?
    @ObservationIgnored private var tokenTask: Task<Void, Never>?
    @ObservationIgnored private var identifyTask: Task<Void, Never>?
    @ObservationIgnored private var upkeepTask: Task<Void, Never>?
    @ObservationIgnored private var liveTask: Task<Void, Never>?
    @ObservationIgnored private var isInBackground = false
    @ObservationIgnored private var startedAt: ContinuousClock.Instant?
    @ObservationIgnored private let pathMonitor = NWPathMonitor()
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let servedLists: ServedListsStore
    @ObservationIgnored var onSignedOut: (() -> Void)?

    init(config: TeakConfig = .current) {
        self.config = config
        ServedListsStore.useSaved(config: config)
        servedLists = ServedListsStore(config: config)
        session = TeakServices.session(config: config, resuming: Self.resumesSession)
        backend = TeakBackend(config: config, session: session)
        spotlight = SpotlightIndexer(session: session)
        favoritesWidget = FavoritesWidgetWriter(backend: backend, container: config.sharedContainer)
        defaults = TeakServices.sharedDefaults(config: config)
        // Known before the first frame, so the library is what opens, not a loading screen.
        user = session.resumedUser
        sessionLoaded = session.resumedUser != nil
        authMode = cachedAuthMode()
    }

    /// UI tests replace the stored session as the app starts, so it isn't resumed there.
    private static var resumesSession: Bool {
        #if DEBUG
        let environment = ProcessInfo.processInfo.environment
        return environment["TEAK_UI_TEST_RESET"] == nil && environment["TEAK_UI_TEST_SESSION"] == nil
        #else
        return true
        #endif
    }

    var updateRequired: Bool { authMode?.requiresUpdate(appVersion: config.version) ?? false }

    var phase: AppPhase {
        if updateRequired { return .updateRequired }
        if keychainFailed, user == nil { return .failed(tr("native.errors.generic")) }
        if !sessionLoaded || (keychainUnavailable && user == nil) { return .loading }
        if user != nil { return .signedIn }
        if !isOnline { return .offline }
        if let configurationError, authMode == nil { return .failed(configurationError) }
        return authMode == nil ? .loading : .signedOut
    }

    func start() {
        guard tasks.isEmpty else { return }
        startedAt = .now
        pathMonitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in self?.isOnline = path.status == .satisfied }
        }
        pathMonitor.start(queue: .main)
        tasks.append(Task { await self.watchSession() })
        tasks.append(Task { await self.watchAuthMode() })
        tasks.append(Task {
            for await authed in self.backend.authStates() {
                self.isBackendAuthenticated = authed
                self.upkeepTask?.cancel()
                if authed {
                    self.startUpkeep()
                } else {
                    self.favoritesWidget.stop()
                }
            }
        })
        tasks.append(Task { await self.timeOutConfiguration() })
        restoreSession()
    }

    /// Reads the stored session. The keychain can be unavailable while the
    /// device is locked; the session is kept and read again on foreground.
    func restoreSession() {
        Task {
            #if DEBUG
            await prepareForUITests()
            #endif
            do {
                let user = try await session.restore()
                keychainUnavailable = false
                keychainFailed = false
                sessionLoaded = true
                if user != nil { authenticateBackend() }
            } catch {
                let locked = (error as? KeychainError)?.status == errSecInteractionNotAllowed
                keychainUnavailable = locked
                keychainFailed = !locked
                sessionLoaded = true
            }
        }
    }

    #if DEBUG
    private func prepareForUITests() async {
        let environment = ProcessInfo.processInfo.environment
        if environment["TEAK_UI_TEST_RESET"] == "1" { await session.clear() }
        if let encoded = environment["TEAK_UI_TEST_SESSION"],
           let workosAuthenticateResponse = Data(base64Encoded: encoded),
           let clientId = environment["TEAK_UI_TEST_CLIENT_ID"] {
            try? await session.adoptForTesting(workosAuthenticateResponse, clientId: clientId)
        }
    }
    #endif

    /// Spotlight and the favorites widget read hundreds of cards and their pictures, so they and the served
    /// lists wait until the library has had the connection to itself.
    private func startUpkeep() {
        upkeepTask = Task {
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            refreshSpotlight()
            favoritesWidget.start()
            await servedLists.refresh()
        }
    }

    /// Holds the live socket while someone is signed in, online and the app isn't in the background.
    private func followLibrary() {
        liveTask?.cancel()
        liveTask = isBackendAuthenticated && isOnline && !isInBackground
            ? Task { [backend] in await backend.followLibrary() } : nil
    }

    func wentToBackground() {
        isInBackground = true
        followLibrary()
    }

    func becameActive() {
        if isInBackground {
            isInBackground = false
            followLibrary()
        }
        if keychainUnavailable || keychainFailed { restoreSession() }
        // Opening the app also makes it active, and everything on screen has just been read.
        if let startedAt, startedAt.duration(to: .now) < .seconds(2) { return }
        Task { await session.reloadIfChanged() }
        backend.refresh()
        if isBackendAuthenticated {
            refreshSpotlight()
            Task { [servedLists] in await servedLists.refresh() }
        }
    }

    private func refreshSpotlight() {
        Task { [spotlight, backend] in await spotlight.refresh(backend) }
    }

    private func watchSession() async {
        var known: SessionUser?
        for await state in await session.states() {
            let previous = known
            known = state.user
            user = state.user
            if previous?.id != state.user?.id {
                if previous != nil { PostHogReporting.reset() }
                identifyTask?.cancel()
                identifyTask = state.user == nil ? nil : Task { await self.identifyAnalyticsUser() }
            }
            // Not awaited: emptying Spotlight can take many seconds, and the
            // next state (a sign-in) must not wait behind it.
            if state == .signedOut {
                Task { [spotlight] in await spotlight.removeAll() }
                favoritesWidget.clear()
                firstPage.clear()
                Task { await ImagePipeline.shared.clear() }
            }
            if previous != nil, state.user == nil {
                authenticateTask?.cancel()
                tokenTask?.cancel()
                onSignedOut?()
                await backend.logout()
            }
        }
    }

    /// Identifies analytics with the Teak user id the backend resolves for this
    /// session, as the web app does. The session's `teakUserId` is WorkOS's
    /// `external_id`, which accounts created since the move to WorkOS don't have.
    private func identifyAnalyticsUser() async {
        while !Task.isCancelled {
            do {
                for try await current in backend.subscribe(V1.currentUser) {
                    PostHogReporting.identify(teakUserId: current.id, email: current.email)
                    return
                }
            } catch {}
            try? await Task.sleep(for: .seconds(3))
        }
    }

    private var modeCacheKey: String { TeakServices.authModeCacheKey(config: config) }

    private func cachedAuthMode() -> AuthMode? { TeakServices.cachedAuthMode(config: config) }

    private func watchAuthMode() async {
        while !Task.isCancelled {
            do {
                for try await mode in backend.subscribe(V1.authConfig) {
                    try await accept(JSONEncoder().encode(mode))
                }
            } catch {
                configurationError = tr("native.errors.signInConfig")
            }
            try? await Task.sleep(for: .seconds(5))
        }
    }

    private func accept(_ data: Data) async {
        guard let next = try? AuthMode.parse(data) else {
            configurationError = tr("native.errors.signInConfig")
            return
        }
        if let current = await session.clientId, current != next.authKitClientId {
            await session.clear()
        }
        authMode = next
        configurationError = nil
        defaults.set(data, forKey: modeCacheKey)
    }

    private func timeOutConfiguration() async {
        try? await Task.sleep(for: .seconds(10))
        if authMode == nil, isOnline { configurationError = tr("native.errors.connectFailed") }
    }

    func retryConfiguration() {
        if keychainFailed {
            keychainFailed = false
            sessionLoaded = false
            restoreSession()
        }
        configurationError = nil
        tasks.append(Task { await self.timeOutConfiguration() })
    }

    func retryConnection() {
        isOnline = pathMonitor.currentPath.status == .satisfied
    }

    private func authenticateBackend() {
        authenticateTask?.cancel()
        authenticateTask = Task {
            var delay: Duration = .seconds(1)
            while !Task.isCancelled {
                do {
                    try await backend.authenticate()
                    break
                } catch {
                    try? await Task.sleep(for: delay)
                    delay = min(delay * 2, .seconds(60))
                }
            }
        }
        tokenTask?.cancel()
        tokenTask = Task { await backend.keepTokenFresh() }
    }

    func signIn(_ method: SignInMethod, using webAuthentication: WebAuthenticationSession) async throws {
        guard let clientId = authMode?.authKitClientId else {
            throw TeakError(message: tr("native.errors.signInConfig"))
        }
        let attempt = await session.beginSignIn()
        let request = AuthKitRequest(clientId: clientId, method: method, workosURL: config.workosURL)
        let callback: URL
        do {
            callback = try await webAuthentication.authenticate(
                using: request.url,
                callback: .customScheme(AuthKitRequest.callbackScheme),
                preferredBrowserSession: method.prefersEphemeralSession ? .ephemeral : .shared,
                additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return
        }
        guard case let .code(code) = try request.callback(from: callback),
              try await session.exchangeCode(code, request: request, attempt: attempt) == .signedIn
        else { return }
        authenticateBackend()
    }

    func signOut() async throws {
        let token = await firstOrNil(within: .seconds(4)) { [session] in try? await session.accessToken() }
        guard let sessionId = await session.clear(), let token else { return }
        let api = TeakAPI(baseURL: config.apiURL, timeout: 10) { _ in token }
        Task.detached {
            _ = try? await api.send(V1.revokeSession(sessionId))
        }
    }

    private func firstOrNil<T: Sendable>(within limit: Duration,
                                         _ operation: @escaping @Sendable () async -> T?) async -> T? {
        let (results, continuation) = AsyncStream.makeStream(of: T?.self)
        Task { continuation.yield(await operation()) }
        Task {
            try? await Task.sleep(for: limit)
            continuation.yield(nil)
        }
        var iterator = results.makeAsyncIterator()
        let first = await iterator.next() ?? nil
        continuation.finish()
        return first
    }

    func deleteAccount() async throws {
        _ = try await backend.send(V1.deleteAccount)
        await session.clear()
    }
}
