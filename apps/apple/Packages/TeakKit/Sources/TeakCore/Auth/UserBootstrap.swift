import Foundation

/// Makes or finds the signed-in person's Teak account: `POST /v1/me/bootstrap`, the one call a new sign-in can
/// make before it has an account.
public struct UserBootstrap: Sendable {
    struct Result: Decodable, Sendable {
        let status: String
    }

    let apiURL: URL
    let transport: any HTTPTransport

    public init(apiURL: URL, transport: any HTTPTransport = URLSessionTransport()) {
        self.apiURL = apiURL
        self.transport = transport
    }

    /// Links or creates the account. `authMethod` is WorkOS's `authentication_method` from the code exchange,
    /// for a new account's `user_signed_up`.
    public func ensureUser(accessToken: String, authMethod: String? = nil) async throws {
        let api = TeakAPI(baseURL: apiURL, transport: transport, timeout: 10) { _ in accessToken }
        let result = try await api.send(V1.bootstrap(authMethod: authMethod))
        switch result.status {
        case "ok": return
        case "verify_email": throw TeakError(message: TeakMessages.verifyEmail)
        case "frozen": throw TeakError(message: TeakMessages.signupsPaused)
        default: throw TeakError(message: TeakMessages.vaultUnavailable)
        }
    }
}
