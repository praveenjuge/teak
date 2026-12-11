import Foundation

public typealias JSONObject = [String: JSONValue]

/// The `/v1` operations the apps call, from `V1Wire.Operations` (generated from the Effect Schemas in
/// packages/api): each request's body is written by its generated model, and its answer read by one and turned
/// into the app's own models (`V1Models.swift`).
public enum V1 {
    private typealias Ops = V1Wire.Operations

    // MARK: Account

    public static let authConfig = call(Ops.getAuthConfig).map { AuthMode($0) }
    public static let currentUser = me.map(\.data.currentUser)
    public static let preferences = me.map { AccountPreferences(locale: $0.data.locale) }
    public static func setLocale(_ locale: String) -> APIRequest<AccountPreferences> {
        call(Ops.updateMe, body: V1Wire.UpdateMeBody(locale: locale)).map { AccountPreferences(locale: $0.locale) }
    }

    public static let deleteAccount = write(Ops.deleteMe)
    static func bootstrap(authMethod: String?) -> APIRequest<UserBootstrap.Result> {
        call(Ops.bootstrapAccount, body: V1Wire.BootstrapAccountBody(authMethod: authMethod, platform: .apple))
            .map { UserBootstrap.Result(status: $0.status.rawValue) }
    }

    public static func revokeSession(_ sessionId: String) -> APIRequest<NoContent> {
        write(Ops.revokeSession, ["sessionId": sessionId])
    }

    // MARK: Cards

    /// The fields a library page shows, and each card's processing so a live view knows to keep reading.
    static let listInclude = "metadata,processing"

    public static func listCards(_ query: QueryParams) -> APIRequest<CardPage> {
        var query = query
        query["include"] = listInclude
        return call(Ops.listCards, query: query).map { CardPage($0) }
    }

    /// The card, in Trash too (`deleted`); nil when it is gone.
    public static func card(_ id: String) -> APIRequest<Card?> {
        optional(Ops.getCard, ["cardId": id], query: ["includeTrashed": "true"]).map { card in try card.map { try Card($0) } }
    }

    public static func createCard(_ body: V1Wire.CreateCardRequest) -> APIRequest<CreatedCard> {
        call(Ops.createCard, body: body).map { CreatedCard(cardId: $0.cardId, resaved: $0.resaved) }
    }

    /// The newest card in the library (not in Trash) saved from this address, or nil.
    public static func duplicateCard(url: String) -> APIRequest<String?> {
        call(Ops.findDuplicateCard, query: ["url": url]).map(\.cardId)
    }

    public static func updateCard(_ id: String, _ body: V1Wire.UpdateCardRequest) -> APIRequest<NoContent> {
        write(Ops.updateCard, ["cardId": id], body: body)
    }

    /// Moves the card to Trash, or with `permanent` deletes a card in Trash for good.
    public static func deleteCard(_ id: String, permanent: Bool = false) -> APIRequest<NoContent> {
        write(Ops.deleteCard, ["cardId": id], query: permanent ? ["permanent": "true"] : [:])
    }

    public static func restoreCard(_ id: String) -> APIRequest<NoContent> {
        write(Ops.restoreCard, ["cardId": id])
    }

    public static func setFavorite(_ id: String, _ favorite: Bool) -> APIRequest<NoContent> {
        write(Ops.setCardFavorite, ["cardId": id], body: V1Wire.FavoriteRequest(isFavorited: favorite))
    }

    /// Pins a card to the top of the library, or unpins it. Over the limit it fails with `PIN_LIMIT_REACHED`.
    public static func setPinned(_ id: String, _ pinned: Bool) -> APIRequest<NoContent> {
        write(Ops.setCardPinned, ["cardId": id], body: V1Wire.PinRequest(isPinned: pinned))
    }

    /// Notes that the card was opened, for the Recently opened sort. Nothing a view shows changes, so none reads again.
    public static func recordOpened(_ id: String) -> APIRequest<NoContent> {
        var request = write(Ops.recordCardOpened, ["cardId": id])
        request.refreshesViews = false
        return request
    }

    public static func setArchived(_ id: String, _ archived: Bool) -> APIRequest<NoContent> {
        updateCard(id, V1Wire.UpdateCardRequest(isArchived: archived))
    }

    public static func setDone(_ id: String, _ done: Bool) -> APIRequest<NoContent> {
        write(done ? Ops.markCardDone : Ops.unmarkCardDone, ["cardId": id])
    }

    public static func refreshCard(_ id: String) -> APIRequest<NoContent> {
        write(Ops.refreshCard, ["cardId": id])
    }

    /// One operation on up to 100 cards; each item is `{ cardId, ... }`.
    public static func bulk(_ operation: V1Wire.BulkCardOperation, _ items: [JSONObject]) -> APIRequest<BulkUpdateResult> {
        call(Ops.bulkCards, body: V1Wire.BulkCardsRequest(items: items.map(JSONValue.object), operation: operation))
            .map { BulkUpdateResult($0) }
    }

    public static let trashCount = call(Ops.getTrashCount).map { TrashCount(count: Double($0.count), more: $0.more) }
    public static let emptyTrash = call(Ops.emptyTrash).map { TrashCount(count: Double($0.count), more: $0.more) }

    /// Whether an empty view hides cards (archived or hidden ones): `view` or `folder`.
    public static func hiddenCards(_ query: QueryParams) -> APIRequest<Bool> {
        call(Ops.getHiddenCards, query: query).map(\.hidden)
    }

    public static func linkSuggestions(_ text: String, excluding cardId: String?) -> APIRequest<[LinkedCard]> {
        var query: QueryParams = ["q": text]
        query["exclude"] = cardId
        return call(Ops.listCardLinkSuggestions, query: query).map { answer in
            answer.items.compactMap { LinkedCard(id: $0.id, title: $0.title, type: $0.type) }
        }
    }

    public static func linkTargets(_ ids: [String]) -> APIRequest<[CardLinkTarget]> {
        var query = QueryParams()
        query[all: "id"] = ids
        return call(Ops.listCardLinkTargets, query: query).map { $0.items.map { CardLinkTarget($0) } }
    }

    public static func backlinks(_ cardId: String) -> APIRequest<CardBacklinks> {
        call(Ops.listCardBacklinks, ["cardId": cardId]).map { answer in
            CardBacklinks(
                backlinks: answer.items.compactMap { LinkedCard(id: $0.id, title: $0.title, type: $0.type) },
                hasMore: answer.hasMore)
        }
    }

    static func createUpload(fileName: String, fileSize: Int, mimeType: String) -> APIRequest<UploadPipeline.Target> {
        call(Ops.createUpload, body: V1Wire.CreateUploadRequest(fileName: fileName, fileSize: Double(fileSize), mimeType: mimeType))
            .map { UploadPipeline.Target(fileKey: $0.fileKey, uploadUrl: $0.uploadUrl) }
    }

    // MARK: Folders

    public static let folders = call(Ops.listFolders).map { $0.items.map { Folder($0) } }

    public static func createFolder(_ body: V1Wire.FolderCreateRequest) -> APIRequest<Folder> {
        call(Ops.createFolder, body: body).map { Folder($0) }
    }

    public static func updateFolder(_ id: String, _ body: V1Wire.FolderUpdateRequest) -> APIRequest<Folder> {
        call(Ops.updateFolder, ["folderId": id], body: body).map { Folder($0) }
    }

    public static func deleteFolder(_ id: String) -> APIRequest<NoContent> {
        write(Ops.deleteFolder, ["folderId": id])
    }

    public static func restoreFolder(_ id: String) -> APIRequest<Folder> {
        call(Ops.restoreFolder, ["folderId": id]).map { Folder($0) }
    }

    public static func addCards(_ cardIds: [String], to folderId: String) -> APIRequest<FolderMembershipResult> {
        call(Ops.addCardsToFolder, ["folderId": folderId], body: V1Wire.FolderCardsRequest(cardIds: cardIds))
            .map { FolderMembershipResult($0) }
    }

    public static func removeCards(_ cardIds: [String], from folderId: String) -> APIRequest<FolderMembershipResult> {
        call(Ops.removeCardsFromFolder, ["folderId": folderId], body: V1Wire.FolderCardsRequest(cardIds: cardIds))
            .map { FolderMembershipResult($0) }
    }

    public static func setCardFolders(_ cardId: String, _ folderIds: [String]) -> APIRequest<NoContent> {
        write(Ops.setCardFolders, ["cardId": cardId], body: V1Wire.SetCardFoldersBody(folderIds: folderIds))
    }

    // MARK: Tags

    public static let tagSummary = call(Ops.getTagSummary).map { $0.summary.map { TagSummary($0) } }
    public static let requestTagSummary = write(Ops.requestTagSummary)
    /// Every tag in the library with its card count, read right away (unlike the summary).
    public static let tags = call(Ops.listTags).map { $0.items.map { TagSummary.Item(name: $0.name, count: $0.count) } }

    public static func startTagOperation(_ kind: TagOperations.Kind, from: String, to: String?) -> APIRequest<TagOperation> {
        switch kind {
        case .rename: call(Ops.renameTag, body: V1Wire.RenameTagBody(from: from, to: to ?? "")).map { TagOperation($0) }
        case .merge: call(Ops.mergeTags, body: V1Wire.MergeTagsBody(from: from, into: to ?? "")).map { TagOperation($0) }
        case .delete: call(Ops.deleteTag, body: V1Wire.DeleteTagBody(tag: from)).map { TagOperation($0) }
        }
    }

    public static func tagOperation(_ id: String) -> APIRequest<TagOperation?> {
        optional(Ops.getTagOperation, ["operationId": id]).map { $0.map { TagOperation($0) } }
    }

    // MARK: Requests

    private static let me = call(Ops.getMe)

    /// A request for `operation` whose answer reads as its generated model.
    static func call<Body, Answer>(_ operation: V1Wire.Operation<Body, Answer>, _ parameters: [String: String] = [:],
                                   query: QueryParams = [:], body: Body? = nil) -> APIRequest<Answer> {
        APIRequest(operation.method, path(operation, parameters), query: query, body: encoded(body))
    }

    /// Like `call`, for an answer that may be gone: a `404` reads as nil.
    static func optional<Body, Answer>(_ operation: V1Wire.Operation<Body, Answer>, _ parameters: [String: String] = [:],
                                       query: QueryParams = [:]) -> APIRequest<Answer?> {
        APIRequest(operation.method, path(operation, parameters), query: query, notFoundIsNull: true)
    }

    /// A write whose answer the app doesn't read.
    static func write<Body, Answer>(_ operation: V1Wire.Operation<Body, Answer>, _ parameters: [String: String] = [:],
                                    query: QueryParams = [:], body: Body? = nil) -> APIRequest<NoContent> {
        APIRequest(operation.method, path(operation, parameters), query: query, body: encoded(body))
    }

    /// The operation's path under the API's base (`v1/cards/abc`), each id one percent-encoded segment.
    private static func path<Body, Answer>(_ operation: V1Wire.Operation<Body, Answer>,
                                           _ parameters: [String: String]) -> String {
        String(operation.path(parameters).dropFirst())
    }

    private static func encoded(_ body: (some Encodable)?) -> JSONValue? {
        body.flatMap { try? JSONValue.encoding($0) }
    }
}

/// The account's display preferences: its language, as a BCP 47 code.
public struct AccountPreferences: Sendable, Hashable {
    public let locale: String

    public init(locale: String) {
        self.locale = locale
    }
}

/// `POST /v1/cards`: the card made, or the one that already had the link (`resaved`).
public struct CreatedCard: Sendable {
    public let cardId: String
    public let resaved: Bool?
}
