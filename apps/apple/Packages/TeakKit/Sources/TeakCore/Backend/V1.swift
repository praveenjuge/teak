import Foundation

public typealias JSONObject = [String: JSONValue]

/// The `/v1` operations the apps call, built by `V1Wire.Requests` (generated from the Effect Schemas in
/// packages/api): each request's body is written by its generated model, and its answer read by one and turned
/// into the app's own models (`V1Models.swift`).
public enum V1 {
    private typealias Req = V1Wire.Requests


    public static let authConfig = call(Req.getAuthConfig()).map { AuthMode($0) }
    public static let currentUser = me.map(\.data.currentUser)
    public static let preferences = me.map { AccountPreferences(locale: $0.data.locale) }
    public static func setLocale(_ locale: String) -> APIRequest<AccountPreferences> {
        call(Req.updateMe(body: V1Wire.UpdateMeBody(locale: locale))).map { AccountPreferences(locale: $0.locale) }
    }

    public static let deleteAccount = write(Req.deleteMe())
    static func bootstrap(authMethod: String?) -> APIRequest<UserBootstrap.Result> {
        call(Req.bootstrapAccount(body: V1Wire.BootstrapAccountBody(authMethod: authMethod, platform: .apple)))
            .map { UserBootstrap.Result(status: $0.status.rawValue) }
    }

    public static func revokeSession(_ sessionId: String) -> APIRequest<NoContent> {
        write(Req.revokeSession(sessionId: sessionId))
    }


    static let listInclude = "metadata,processing"

    public static func listCards(_ query: QueryParams) -> APIRequest<CardPage> {
        var query = query
        query["include"] = listInclude
        return call(Req.listCards(), query: query).map { CardPage($0) }
    }

    /// The card, in Trash too (`deleted`); nil when it is gone.
    public static func card(_ id: String) -> APIRequest<Card?> {
        optional(Req.getCard(cardId: id, query: .init(includeTrashed: true))).map { card in try card.map { try Card($0) } }
    }

    public static func createCard(_ body: V1Wire.CreateCardRequest) -> APIRequest<CreatedCard> {
        call(Req.createCard(body: body)).map { CreatedCard(cardId: $0.cardId, resaved: $0.resaved) }
    }

    /// The newest card in the library (not in Trash) saved from this address, or nil.
    public static func duplicateCard(url: String) -> APIRequest<String?> {
        call(Req.findDuplicateCard(query: .init(url: url))).map(\.cardId)
    }

    public static func updateCard(_ id: String, _ body: V1Wire.UpdateCardRequest) -> APIRequest<NoContent> {
        write(Req.updateCard(cardId: id, body: body))
    }

    /// Moves the card to Trash, or with `permanent` deletes a card in Trash for good.
    public static func deleteCard(_ id: String, permanent: Bool = false) -> APIRequest<NoContent> {
        write(Req.deleteCard(cardId: id, query: .init(permanent: permanent ? true : nil)))
    }

    public static func restoreCard(_ id: String) -> APIRequest<NoContent> {
        write(Req.restoreCard(cardId: id))
    }

    public static func setFavorite(_ id: String, _ favorite: Bool) -> APIRequest<NoContent> {
        write(Req.setCardFavorite(cardId: id, body: V1Wire.FavoriteRequest(isFavorited: favorite)))
    }

    /// Pins a card to the top of the library, or unpins it. Over the limit it fails with `PIN_LIMIT_REACHED`.
    public static func setPinned(_ id: String, _ pinned: Bool) -> APIRequest<NoContent> {
        write(Req.setCardPinned(cardId: id, body: V1Wire.PinRequest(isPinned: pinned)))
    }

    /// Notes that the card was opened, for the Recently opened sort. Nothing a view shows changes, so none reads again.
    public static func recordOpened(_ id: String) -> APIRequest<NoContent> {
        var request = write(Req.recordCardOpened(cardId: id))
        request.refreshesViews = false
        return request
    }

    /// What is left of today's Revisit deck, or the next one once none is. Teak picks the cards, so every device
    /// shows the same ones. `seen` are the cards shown here already; `startOver` deals the whole view again.
    /// It changes no card, so no view reads again.
    public static func revisitDeck(_ query: LibraryQuery, seen: [String] = [], startOver: Bool = false,
                                   now: Date = Date(), timeZone: TimeZone = .current) -> APIRequest<RevisitDeck> {
        var body = query.revisitView(now: now, timeZone: timeZone)
        body.timeZone = timeZone.identifier
        body.seen = seen
        body.startOver = startOver
        var request = call(Req.dealRevisitDeck(body: body)).map { answer in
            RevisitDeck(cards: answer.items.compactMap { CardSummary($0) }, hasMore: answer.hasMore)
        }
        request.refreshesViews = false
        return request
    }

    /// Remembers that a card was kept in Revisit, or with `kept` false takes that back.
    public static func recordRevisited(_ id: String, kept: Bool) -> APIRequest<NoContent> {
        var request = write(Req.recordCardRevisited(cardId: id, body: V1Wire.RecordCardRevisitedBody(kept: kept)))
        request.refreshesViews = false
        return request
    }

    public static func setArchived(_ id: String, _ archived: Bool) -> APIRequest<NoContent> {
        updateCard(id, V1Wire.UpdateCardRequest(isArchived: archived))
    }

    public static func setDone(_ id: String, _ done: Bool) -> APIRequest<NoContent> {
        write(done ? Req.markCardDone(cardId: id) : Req.unmarkCardDone(cardId: id))
    }

    public static func refreshCard(_ id: String) -> APIRequest<NoContent> {
        write(Req.refreshCard(cardId: id))
    }

    /// One operation on up to 100 cards; each item is `{ cardId, ... }`.
    public static func bulk(_ operation: V1Wire.BulkCardOperation, _ items: [JSONObject]) -> APIRequest<BulkUpdateResult> {
        call(Req.bulkCards(body: V1Wire.BulkCardsRequest(items: items.map(JSONValue.object), operation: operation)))
            .map { BulkUpdateResult($0) }
    }

    public static let trashCount = call(Req.getTrashCount()).map { TrashCount(count: Double($0.count), more: $0.more) }
    public static let emptyTrash = call(Req.emptyTrash()).map { TrashCount(count: Double($0.count), more: $0.more) }

    /// Whether an empty view hides cards (archived or hidden ones): `view` or `folder`.
    public static func hiddenCards(_ query: QueryParams) -> APIRequest<Bool> {
        call(Req.getHiddenCards(), query: query).map(\.hidden)
    }

    public static func linkSuggestions(_ text: String, excluding cardId: String?) -> APIRequest<[LinkedCard]> {
        call(Req.listCardLinkSuggestions(query: .init(q: text, exclude: cardId))).map { answer in
            answer.items.compactMap { LinkedCard(id: $0.id, title: $0.title, type: $0.type) }
        }
    }

    public static func linkTargets(_ ids: [String]) -> APIRequest<[CardLinkTarget]> {
        call(Req.listCardLinkTargets(query: .init(id: ids))).map { $0.items.map { CardLinkTarget($0) } }
    }

    public static func backlinks(_ cardId: String) -> APIRequest<CardBacklinks> {
        call(Req.listCardBacklinks(cardId: cardId)).map { answer in
            CardBacklinks(
                backlinks: answer.items.compactMap { LinkedCard(id: $0.id, title: $0.title, type: $0.type) },
                hasMore: answer.hasMore)
        }
    }

    static func createUpload(fileName: String, fileSize: Int, mimeType: String,
                             card: V1Wire.UploadCard) -> APIRequest<UploadPipeline.Target> {
        call(Req.createUpload(body: V1Wire.CreateUploadRequest(
            fileName: fileName, fileSize: Double(fileSize), mimeType: mimeType, card: card)))
            .map { UploadPipeline.Target(fileKey: $0.fileKey, uploadUrl: $0.uploadUrl, cardId: $0.cardId) }
    }

    /// Changes no card, so no view reads again.
    static func prepareMultipartUpload(_ body: V1Wire.PrepareMultipartUploadBody)
        -> APIRequest<V1Wire.PrepareMultipartUploadAnswer> {
        var request = call(Req.prepareMultipartUpload(body: body))
        request.refreshesViews = false
        return request
    }

    static func recordMultipartPart(sessionId: String, _ body: V1Wire.RecordMultipartPartBody) -> APIRequest<NoContent> {
        var request = write(Req.recordMultipartPart(sessionId: sessionId, body: body))
        request.refreshesViews = false
        return request
    }

    static func completeMultipartUpload(sessionId: String) -> APIRequest<V1Wire.CompleteMultipartUploadAnswer> {
        call(Req.completeMultipartUpload(sessionId: sessionId))
    }


    public static let folders = call(Req.listFolders()).map { $0.items.map { Folder($0) } }

    public static func createFolder(_ body: V1Wire.FolderCreateRequest) -> APIRequest<Folder> {
        call(Req.createFolder(body: body)).map { Folder($0) }
    }

    public static func updateFolder(_ id: String, _ body: V1Wire.FolderUpdateRequest) -> APIRequest<Folder> {
        call(Req.updateFolder(folderId: id, body: body)).map { Folder($0) }
    }

    public static func deleteFolder(_ id: String) -> APIRequest<NoContent> {
        write(Req.deleteFolder(folderId: id))
    }

    public static func restoreFolder(_ id: String) -> APIRequest<Folder> {
        call(Req.restoreFolder(folderId: id)).map { Folder($0) }
    }

    public static func addCards(_ cardIds: [String], to folderId: String) -> APIRequest<FolderMembershipResult> {
        call(Req.addCardsToFolder(folderId: folderId, body: V1Wire.FolderCardsRequest(cardIds: cardIds)))
            .map { FolderMembershipResult($0) }
    }

    public static func removeCards(_ cardIds: [String], from folderId: String) -> APIRequest<FolderMembershipResult> {
        call(Req.removeCardsFromFolder(folderId: folderId, body: V1Wire.FolderCardsRequest(cardIds: cardIds)))
            .map { FolderMembershipResult($0) }
    }

    public static func setCardFolders(_ cardId: String, _ folderIds: [String]) -> APIRequest<NoContent> {
        write(Req.setCardFolders(cardId: cardId, body: V1Wire.SetCardFoldersBody(folderIds: folderIds)))
    }


    public static let tagSummary = call(Req.getTagSummary()).map { $0.summary.map { TagSummary($0) } }
    /// Every tag in the library with its card count, read right away (unlike the summary).
    public static let tags = call(Req.listTags()).map { $0.items.map { TagSummary.Item(name: $0.name, count: $0.count) } }

    public static func startTagOperation(_ kind: TagOperations.Kind, from: String, to: String?) -> APIRequest<TagOperation> {
        switch kind {
        case .rename: call(Req.renameTag(body: V1Wire.RenameTagBody(from: from, to: to ?? ""))).map { TagOperation($0) }
        case .merge: call(Req.mergeTags(body: V1Wire.MergeTagsBody(from: from, into: to ?? ""))).map { TagOperation($0) }
        case .delete: call(Req.deleteTag(body: V1Wire.DeleteTagBody(tag: from))).map { TagOperation($0) }
        }
    }

    public static func tagOperation(_ id: String) -> APIRequest<TagOperation?> {
        optional(Req.getTagOperation(operationId: id)).map { $0.map { TagOperation($0) } }
    }


    private static let me = call(Req.getMe())

    static func call<Body, Answer>(_ request: V1Wire.Request<Body, Answer>, query: QueryParams = [:]) -> APIRequest<Answer> {
        APIRequest(request.operation.method, path(request), query: QueryParams(request.query).adding(query),
                   body: encoded(request.body))
    }

    static func optional<Body, Answer>(_ request: V1Wire.Request<Body, Answer>) -> APIRequest<Answer?> {
        APIRequest(request.operation.method, path(request), query: QueryParams(request.query), notFoundIsNull: true)
    }

    static func write<Body, Answer>(_ request: V1Wire.Request<Body, Answer>) -> APIRequest<NoContent> {
        APIRequest(request.operation.method, path(request), query: QueryParams(request.query), body: encoded(request.body))
    }

    private static func path<Body, Answer>(_ request: V1Wire.Request<Body, Answer>) -> String {
        String(request.path.dropFirst())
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
