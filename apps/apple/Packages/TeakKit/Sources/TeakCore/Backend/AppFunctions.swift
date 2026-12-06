import Foundation

public struct AppFunction<Value: Decodable & Sendable>: Sendable {
    public let name: String

    init(_ name: String) {
        self.name = name
    }
}

public enum AppFunctions {
    public static let searchCardSummaries = AppFunction<CardSummaryPageResult>("cards:searchMobileCardSummariesPaginated")
    public static let getCard = AppFunction<Card?>("cards:getCard")
    public static let findDuplicateCard = AppFunction<Card?>("cards:findDuplicateCard")
    public static let createCard = AppFunction<String>("cards:createCard")
    public static let updateCardField = AppFunction<AppVoid>("cards:updateCardField")
    public static let permanentDeleteCard = AppFunction<AppVoid>("cards:permanentDeleteCard")
    public static let emptyTrash = AppFunction<TrashCount>("cards:emptyTrash")
    public static let trashCount = AppFunction<TrashCount>("cards:trashCount")
    public static let bulkUpdateCards = AppFunction<BulkUpdateResult>("cards:bulkUpdateCards")
    public static let reprocessCard = AppFunction<ReprocessResult>("cards:reprocessCard")
    public static let getCardLinkTargets = AppFunction<[CardLinkTarget]>("cards:getCardLinkTargets")
    public static let getCardBacklinks = AppFunction<CardBacklinks>("cards:getCardBacklinks")
    public static let searchCardLinkSuggestions = AppFunction<[LinkedCard]>("cards:searchCardLinkSuggestions")
    public static let viewHasHiddenCards = AppFunction<Bool>("cards:viewHasHiddenCards")
    public static let requestSemanticResults = AppFunction<SemanticResult>("search/semanticActions:requestSemanticResults")
    public static let listFolders = AppFunction<[Folder]>("folders:listFolders")
    public static let createFolder = AppFunction<Folder>("folders:createFolder")
    public static let updateFolder = AppFunction<Folder>("folders:updateFolder")
    public static let deleteFolder = AppFunction<String>("folders:deleteFolder")
    public static let restoreFolder = AppFunction<Folder>("folders:restoreFolder")
    public static let addCardsToFolder = AppFunction<FolderMembershipResult>("folders:addCardsToFolder")
    public static let removeCardsFromFolder = AppFunction<FolderMembershipResult>("folders:removeCardsFromFolder")
    public static let setCardFolders = AppFunction<[String]>("folders:setCardFolders")
    public static let listTagSummary = AppFunction<TagSummary?>("tags:listTagSummary")
    public static let requestTagSummary = AppFunction<AppVoid>("tags:requestTagSummary")
    public static let startTagOperation = AppFunction<TagOperation>("tags:startTagOperation")
    public static let getTagOperation = AppFunction<TagOperation?>("tags:getTagOperation")
    static let uploadAndCreateCard = AppFunction<UploadPipeline.Prepared>("cards:uploadAndCreateCard")
    static let finalizeUploadedCard = AppFunction<UploadPipeline.Finalized>("cards:finalizeUploadedCard")
    public static let getCurrentUser = AppFunction<CurrentUser?>("auth:getCurrentUser")
    public static let getAuthMode = AppFunction<AuthMode>("auth:getAuthMode")
    static let ensureUser = AppFunction<UserBootstrap.Result>("workosBootstrap:ensureUser")
    static let ensureUserWithSignup = AppFunction<UserBootstrap.Result>("workosBootstrap:ensureUserWithSignup")
    public static let revokeAuthkitSession = AppFunction<AppVoid>("securitySessions:revokeAuthkitSession")
    public static let deleteMyAccount = AppFunction<AppVoid>("accountDeletion:deleteMyAccount")
    public static let getPreferences = AppFunction<AccountPreferences?>("settings/preferences:getPreferences")
    public static let setLocale = AppFunction<AccountPreferences>("settings/preferences:setLocale")
}

/// The account's display preferences: its language, as a BCP 47 code.
public struct AccountPreferences: Decodable, Sendable, Hashable {
    public let locale: String
}

public extension AppCaller {
    func query<Value: Decodable & Sendable>(_ function: AppFunction<Value>, _ args: AppArgs = [:]) async throws -> Value {
        try await query(function.name, args)
    }

    func mutation<Value: Decodable & Sendable>(_ function: AppFunction<Value>, _ args: AppArgs = [:]) async throws -> Value {
        try await mutation(function.name, args)
    }

    func action<Value: Decodable & Sendable>(_ function: AppFunction<Value>, _ args: AppArgs = [:]) async throws -> Value {
        try await action(function.name, args)
    }
}
