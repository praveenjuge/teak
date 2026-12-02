import TeakCore

/// Teak's backend for Shortcuts, Siri and controls, signed in as the app is.
/// It reads only TeakCore, so an extension can run these intents too.
enum IntentSession {
    static func http() async throws -> ConvexHTTP {
        guard !TeakServices.requiresUpdate() else { throw updateRequired }
        let session = TeakServices.session()
        guard try await session.restore() != nil else { throw signedOut }
        return TeakServices.http(session: session)
    }

    static func requireSignedIn() async throws {
        guard try await TeakServices.session().restore() != nil else { throw signedOut }
    }

    static var signedOut: TeakError { TeakError(message: tr("native.app.saveRequest.signedOutMessage")) }
    static var updateRequired: TeakError { TeakError(message: tr("native.app.updateRequired.message")) }
}
