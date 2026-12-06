import Foundation

public struct UserBootstrap: Sendable {
    struct Result: Decodable, Sendable {
        let status: String
    }

    let appAPIURL: URL
    let transport: any HTTPTransport

    public init(appAPIURL: URL, transport: any HTTPTransport = URLSessionTransport()) {
        self.appAPIURL = appAPIURL
        self.transport = transport
    }

    /// Links or creates the account. `authMethod` is WorkOS's `authentication_method` from the code exchange,
    /// for a new account's `user_signed_up`.
    public func ensureUser(accessToken: String, authMethod: String? = nil) async throws {
        let api = AppAPI(baseURL: appAPIURL, transport: transport, timeout: 10) { _ in accessToken }
        var signup: AppArgs = ["platform": "apple"]
        if let authMethod { signup["authMethod"] = .string(authMethod) }
        let result = try await api.mutation(AppFunctions.ensureUserWithSignup, signup)
        switch result.status {
        case "ok": return
        case "verify_email": throw TeakError(message: TeakMessages.verifyEmail)
        case "frozen": throw TeakError(message: TeakMessages.signupsPaused)
        default: throw TeakError(message: TeakMessages.vaultUnavailable)
        }
    }
}
