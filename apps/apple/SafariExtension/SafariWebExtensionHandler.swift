import Foundation
import SafariServices
import TeakCore

#if os(macOS)
import AppKit
#endif

final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        AppLanguage.reload()
        let request = context.inputItems.first as? NSExtensionItem
        let message = request?.userInfo?[SFExtensionMessageKey]
        let payload = message as? [String: Any]
        let type = payload?["version"] as? Int == 1 ? payload?["type"] as? String : nil
        let fields = SafariRequests.Fields(payload ?? [:])
        nonisolated(unsafe) let context = context
        Task {
            let reply = await SafariRequests().handle(type: type, fields)
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: reply]
            context.completeRequest(returningItems: [response], completionHandler: nil)
        }
    }
}

/// Replies to the popup and the background page. Teak's own messages go as a `code`, which the
/// extension reads from its `_locales` so it stays in the browser's language; error text from the
/// backend goes as `message`.
struct SafariRequests {
    /// The values a request carries, read once so the request can cross into a task.
    struct Fields: Sendable {
        var url: String?
        var text: String?
        var title: String?
        var cardId: String?
        var tags: [String]?
        var notes: String?

        init(_ payload: [String: Any]) {
            url = payload["url"] as? String
            text = payload["text"] as? String
            title = payload["title"] as? String
            cardId = payload["cardId"] as? String
            tags = payload["tags"] as? [String]
            notes = payload["notes"] as? String
        }
    }

    /// How many of the library's tags the popup gets to suggest from.
    static let suggestedTagLimit = 200

    let session = TeakServices.session()

    func handle(type: String?, _ fields: Fields) async -> [String: Any] {
        switch type {
        case "getAuthState": return await authState()
        case "startSignIn": return await openInApp(TeakLink.connect.url, failure: "openFromApplications")
        case "saveCurrentPage": return await savePage(fields.url)
        case "saveText": return await saveText(fields)
        case "updateCard": return await updateCard(fields)
        case "openCard":
            guard let id = fields.cardId, !id.isEmpty else { return ["status": "error", "code": "invalidRequest"] }
            return await openInApp(TeakLink.card(id).url, failure: "openFromApplications")
        case "signOut": return await signOut()
        case nil: return ["status": "error", "code": "invalidRequest"]
        default: return ["status": "error", "code": "unsupportedRequest"]
        }
    }

    private func authState() async -> [String: Any] {
        do {
            guard try await session.restore() != nil, try await session.accessToken() != nil else {
                return ["authenticated": false, "status": "signed-out"]
            }
            return ["authenticated": true]
        } catch {
            return ["status": "error", "message": error.teakMessage]
        }
    }

    /// The Mac opens Teak itself; iPhone and iPad hand the link back for Safari to open in a tab.
    private func openInApp(_ url: URL, failure: String) async -> [String: Any] {
        #if os(macOS)
        let opened = await MainActor.run { NSWorkspace.shared.open(url) }
        return opened ? ["status": "opening-app"] : ["status": "error", "code": failure]
        #else
        return ["status": "open-url", "url": url.absoluteString]
        #endif
    }

    /// Runs a call that needs the signed-in account, answering signed-out and failed calls the
    /// same way for every request.
    private func signedIn(_ body: (TeakAPI) async throws -> [String: Any]) async -> [String: Any] {
        do {
            guard try await session.restore() != nil else { return ["status": "unauthenticated"] }
            let api = TeakServices.http(session: session)
            return try await body(api)
        } catch let error as TeakError where error.code == TeakError.unauthenticatedCode {
            return ["status": "unauthenticated"]
        } catch {
            return ["status": "error", "message": error.teakMessage]
        }
    }

    /// Saves a page or link, unless it's already in the library: then it answers with the card
    /// that has it, and its tags and note to edit, and the card keeps its place.
    private func savePage(_ raw: String?) async -> [String: Any] {
        guard let url = SafeURL.sanitize(raw)?.absoluteString else {
            return ["status": "error", "code": "openRegularWebsite"]
        }
        return await signedIn { api in
            try await TeakServices.requireCurrentVersion(using: api)
            async let library = libraryTags(api)
            if let id = try await api.send(V1.duplicateCard(url: url)),
               let card = try await api.send(V1.card(id)), card.isDeleted != true
            {
                return [
                    "status": "duplicate", "cardId": id, "tags": card.tags ?? [], "notes": card.notes ?? "",
                    "libraryTags": await library,
                ]
            }
            let id = try await api.send(V1.createCard(["content": .string(url), "cardType": "link", "url": .string(url)]))
                .cardId
            return ["status": "saved", "cardId": id, "tags": [String](), "notes": "", "libraryTags": await library]
        }
    }

    /// Saves selected text as a text card that remembers the page it came from.
    private func saveText(_ fields: Fields) async -> [String: Any] {
        guard let text = fields.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            return ["status": "error", "code": "invalidRequest"]
        }
        var body: JSONObject = ["content": .string(text), "cardType": "text"]
        if let source = SafeURL.sanitize(fields.url)?.absoluteString {
            body["sourceUrl"] = .string(source)
            if let title = fields.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
                body["sourceTitle"] = .string(String(title.prefix(300)))
            }
        }
        return await signedIn { api in
            try await TeakServices.requireCurrentVersion(using: api)
            return ["status": "saved", "cardId": try await api.send(V1.createCard(body)).cardId]
        }
    }

    /// Replaces a card's tags or note, whichever the request carries.
    private func updateCard(_ fields: Fields) async -> [String: Any] {
        guard let id = fields.cardId, !id.isEmpty, fields.tags != nil || fields.notes != nil else {
            return ["status": "error", "code": "invalidRequest"]
        }
        let tags = fields.tags.map { CardEdit.adding($0.joined(separator: ","), to: []) }
        if tags?.contains(where: { $0.utf16.count > TagOperations.maxNameLength }) == true {
            return ["status": "error", "code": "tagsFailed"]
        }
        return await signedIn { api in
            if let tags {
                _ = try await api.send(CardFieldChange.tags(tags).request(cardId: id))
            }
            if let notes = fields.notes {
                let trimmed = notes.trimmingCharacters(in: .whitespacesAndNewlines)
                _ = try await api.send(CardFieldChange.notes(trimmed.isEmpty ? nil : notes).request(cardId: id))
            }
            return ["status": "updated"]
        }
    }

    /// The library's tags, most used first, for the popup to suggest. A failure only costs the
    /// suggestions.
    private func libraryTags(_ api: TeakAPI) async -> [String] {
        let items = (try? await api.send(V1.tags)) ?? []
        return items.sorted { $0.count > $1.count }.prefix(Self.suggestedTagLimit).map(\.name)
    }

    private func signOut() async -> [String: Any] {
        do {
            guard try await session.restore() != nil, try await session.accessToken() != nil,
                  let sessionId = await session.sessionId
            else {
                await session.clear()
                return ["status": "signed-out"]
            }
            _ = try await TeakServices.http(session: session).send(V1.revokeSession(sessionId))
            await session.clear()
            return ["status": "signed-out"]
        } catch {
            return ["status": "error", "code": "signOutCheckConnection"]
        }
    }
}
