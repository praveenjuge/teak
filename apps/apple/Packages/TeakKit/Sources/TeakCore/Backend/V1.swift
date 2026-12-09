import Foundation

public typealias JSONObject = [String: JSONValue]

/// The `/v1` operations the apps call (`PUBLIC_API_OPERATIONS` in `packages/shared/publicApiContract.ts`), each
/// bound to the type its answer reads as. Lists answer `{ items }`; the ones the apps read whole are unwrapped
/// here.
public enum V1 {
    // MARK: Account

    public static let authConfig = APIRequest<AuthMode>("GET", "v1/auth/config")
    public static let currentUser = me.map(\.data.currentUser)
    public static let preferences = me.map { AccountPreferences(locale: $0.data.locale) }
    public static func setLocale(_ locale: String) -> APIRequest<AccountPreferences> {
        APIRequest("PATCH", "v1/me", body: ["locale": .string(locale)])
    }

    public static let deleteAccount = APIRequest<NoContent>("DELETE", "v1/me")
    static func bootstrap(authMethod: String?) -> APIRequest<UserBootstrap.Result> {
        var body: JSONObject = ["platform": "apple"]
        if let authMethod { body["authMethod"] = .string(authMethod) }
        return APIRequest("POST", "v1/me/bootstrap", body: .object(body))
    }

    public static func revokeSession(_ sessionId: String) -> APIRequest<NoContent> {
        APIRequest("DELETE", "v1/sessions/\(segment(sessionId))")
    }

    // MARK: Cards

    /// The fields a library page shows, and each card's processing so a live view knows to keep reading.
    static let listInclude = "metadata,processing"

    public static func listCards(_ query: QueryParams) -> APIRequest<CardPage> {
        var query = query
        query["include"] = listInclude
        return APIRequest("GET", "v1/cards", query: query)
    }

    /// The card, in Trash too (`deleted`); nil when it is gone.
    public static func card(_ id: String) -> APIRequest<Card?> {
        APIRequest("GET", "v1/cards/\(segment(id))", query: ["includeTrashed": "true"], notFoundIsNull: true)
    }

    public static func createCard(_ body: JSONObject) -> APIRequest<CreatedCard> {
        APIRequest("POST", "v1/cards", body: .object(body))
    }

    /// The newest card in the library (not in Trash) saved from this address, or nil.
    public static func duplicateCard(url: String) -> APIRequest<String?> {
        APIRequest<Duplicate>("GET", "v1/cards/duplicate", query: ["url": url]).map(\.cardId)
    }

    public static func updateCard(_ id: String, _ body: JSONObject) -> APIRequest<NoContent> {
        APIRequest("PATCH", "v1/cards/\(segment(id))", body: .object(body))
    }

    /// Moves the card to Trash, or with `permanent` deletes a card in Trash for good.
    public static func deleteCard(_ id: String, permanent: Bool = false) -> APIRequest<NoContent> {
        APIRequest("DELETE", "v1/cards/\(segment(id))", query: permanent ? ["permanent": "true"] : [:])
    }

    public static func restoreCard(_ id: String) -> APIRequest<NoContent> {
        APIRequest("POST", "v1/cards/\(segment(id))/restore")
    }

    public static func setFavorite(_ id: String, _ favorite: Bool) -> APIRequest<NoContent> {
        APIRequest("PATCH", "v1/cards/\(segment(id))/favorite", body: ["isFavorited": .bool(favorite)])
    }

    /// Pins a card to the top of the library, or unpins it. Over the limit it fails with `PIN_LIMIT_REACHED`.
    public static func setPinned(_ id: String, _ pinned: Bool) -> APIRequest<NoContent> {
        APIRequest("PATCH", "v1/cards/\(segment(id))/pin", body: ["isPinned": .bool(pinned)])
    }

    /// Notes that the card was opened, for the Recently opened sort. Nothing a view shows changes, so none reads again.
    public static func recordOpened(_ id: String) -> APIRequest<NoContent> {
        var request = APIRequest<NoContent>("POST", "v1/cards/\(segment(id))/opened")
        request.refreshesViews = false
        return request
    }

    public static func setArchived(_ id: String, _ archived: Bool) -> APIRequest<NoContent> {
        updateCard(id, ["isArchived": .bool(archived)])
    }

    public static func setDone(_ id: String, _ done: Bool) -> APIRequest<NoContent> {
        APIRequest(done ? "POST" : "DELETE", "v1/cards/\(segment(id))/done")
    }

    public static func refreshCard(_ id: String) -> APIRequest<NoContent> {
        APIRequest("POST", "v1/cards/\(segment(id))/refresh")
    }

    public static func bulk(_ operation: String, _ items: [JSONObject]) -> APIRequest<BulkUpdateResult> {
        APIRequest("POST", "v1/cards/bulk", body: ["operation": .string(operation), "items": .array(items.map(JSONValue.object))])
    }

    public static let trashCount = APIRequest<TrashCount>("GET", "v1/trash/count")
    public static let emptyTrash = APIRequest<TrashCount>("DELETE", "v1/trash")

    /// Whether an empty view hides cards (archived or hidden ones): `view` or `folder`.
    public static func hiddenCards(_ query: QueryParams) -> APIRequest<Bool> {
        APIRequest<Hidden>("GET", "v1/cards/hidden", query: query).map(\.hidden)
    }

    public static func linkSuggestions(_ text: String, excluding cardId: String?) -> APIRequest<[LinkedCard]> {
        var query: QueryParams = ["q": text]
        query["exclude"] = cardId
        return APIRequest<Items<LinkedCard>>("GET", "v1/cards/link-suggestions", query: query).map(\.items)
    }

    public static func linkTargets(_ ids: [String]) -> APIRequest<[CardLinkTarget]> {
        var query = QueryParams()
        query[all: "id"] = ids
        return APIRequest<Items<CardLinkTarget>>("GET", "v1/cards/link-targets", query: query).map(\.items)
    }

    public static func backlinks(_ cardId: String) -> APIRequest<CardBacklinks> {
        APIRequest("GET", "v1/cards/\(segment(cardId))/backlinks")
    }

    static func createUpload(fileName: String, fileSize: Int, mimeType: String) -> APIRequest<UploadPipeline.Target> {
        APIRequest("POST", "v1/uploads", body: [
            "fileName": .string(fileName), "fileSize": .number(fileSize), "mimeType": .string(mimeType),
        ])
    }

    // MARK: Folders

    public static let folders = APIRequest<Items<Folder>>("GET", "v1/folders").map(\.items)

    public static func createFolder(_ body: JSONObject) -> APIRequest<Folder> {
        APIRequest("POST", "v1/folders", body: .object(body))
    }

    public static func updateFolder(_ id: String, _ body: JSONObject) -> APIRequest<Folder> {
        APIRequest("PATCH", "v1/folders/\(segment(id))", body: .object(body))
    }

    public static func deleteFolder(_ id: String) -> APIRequest<NoContent> {
        APIRequest("DELETE", "v1/folders/\(segment(id))")
    }

    public static func restoreFolder(_ id: String) -> APIRequest<Folder> {
        APIRequest("POST", "v1/folders/\(segment(id))/restore")
    }

    public static func addCards(_ cardIds: [String], to folderId: String) -> APIRequest<FolderMembershipResult> {
        APIRequest("POST", "v1/folders/\(segment(folderId))/cards", body: ["cardIds": .array(cardIds.map(JSONValue.string))])
    }

    public static func removeCards(_ cardIds: [String], from folderId: String) -> APIRequest<FolderMembershipResult> {
        APIRequest("DELETE", "v1/folders/\(segment(folderId))/cards", body: ["cardIds": .array(cardIds.map(JSONValue.string))])
    }

    public static func setCardFolders(_ cardId: String, _ folderIds: [String]) -> APIRequest<NoContent> {
        APIRequest("PUT", "v1/cards/\(segment(cardId))/folders", body: ["folderIds": .array(folderIds.map(JSONValue.string))])
    }

    // MARK: Tags

    public static let tagSummary = APIRequest<TagSummaryAnswer>("GET", "v1/tags/summary").map(\.summary)
    public static let requestTagSummary = APIRequest<NoContent>("POST", "v1/tags/summary")
    /// Every tag in the library with its card count, read right away (unlike the summary).
    public static let tags = APIRequest<Items<TagSummary.Item>>("GET", "v1/tags").map(\.items)

    public static func startTagOperation(_ kind: TagOperations.Kind, from: String, to: String?) -> APIRequest<TagOperation> {
        switch kind {
        case .rename: APIRequest("POST", "v1/tags/rename", body: ["from": .string(from), "to": .string(to ?? "")])
        case .merge: APIRequest("POST", "v1/tags/merge", body: ["from": .string(from), "into": .string(to ?? "")])
        case .delete: APIRequest("POST", "v1/tags/delete", body: ["tag": .string(from)])
        }
    }

    public static func tagOperation(_ id: String) -> APIRequest<TagOperation?> {
        APIRequest("GET", "v1/tags/operations/\(segment(id))", notFoundIsNull: true)
    }

    // MARK: Answers

    private static let me = APIRequest<MeAnswer>("GET", "v1/me")

    /// An id as one path segment: nothing in it can reach another route.
    static func segment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_"))) ?? ""
    }

    public struct Items<Item: Decodable & Sendable>: Decodable, Sendable {
        public let items: [Item]
    }

    struct Duplicate: Decodable, Sendable {
        let cardId: String?
    }

    struct Hidden: Decodable, Sendable {
        let hidden: Bool
    }

    public struct TagSummaryAnswer: Decodable, Sendable {
        public let summary: TagSummary?
    }

    struct MeAnswer: Decodable, Sendable {
        struct Profile: Decodable, Sendable {
            let id: String
            let email: String?
            let cardCount: Double?
            let canCreateCard: Bool?
            let plan: String?
            let locale: String

            var currentUser: CurrentUser {
                CurrentUser(id: id, email: email ?? "", hasPremium: plan == "pro", cardCount: cardCount ?? 0,
                            canCreateCard: canCreateCard ?? true)
            }
        }

        let data: Profile
    }
}

/// The account's display preferences: its language, as a BCP 47 code.
public struct AccountPreferences: Decodable, Sendable, Hashable {
    public let locale: String

    public init(locale: String) {
        self.locale = locale
    }
}

/// `POST /v1/cards`: the card made, or the one that already had the link (`resaved`).
public struct CreatedCard: Decodable, Sendable {
    public let cardId: String
    public let resaved: Bool?
}
