import TeakCore

enum IntentSession {
    static func http() async throws -> TeakAPI {
        let session = TeakServices.session()
        guard try await session.restore() != nil else { throw signedOut }
        let http = TeakServices.http(session: session)
        try await TeakServices.requireCurrentVersion(using: http)
        return http
    }

    static func requireSignedIn() async throws {
        guard try await TeakServices.session().restore() != nil else { throw signedOut }
    }

    static var signedOut: TeakError { TeakError(message: tr("native.app.saveRequest.signedOutMessage")) }
}
