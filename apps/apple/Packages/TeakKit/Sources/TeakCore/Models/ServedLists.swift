import Foundation
import os

/// The word lists and file types the backend serves (`clientLists` in `packages/shared/service/clientLists.ts`), so
/// changing one needs a deploy and no App Store release. The copy built into the app stands in until one has
/// been read, and whenever what was served can't be. Android's `ServedLists` is the same port.
public struct ServedLists: Decodable, Sendable {
    public let cardTypeLabels: [String: String]
    public let cardTypeAliases: [String: String]
    public let linkCategoryDoneVerbs: [String: String]
    public let visualStyleAliases: [String: String]
    public let colorHueAliases: [String: String]
    public let searchIsWords: [String: [String]]
    public let genericMimeTypes: [String]
    public let fileFormats: [FileFormat]

    public static let builtIn = ServedLists(SharedConstants.shared)

    private static let inUse = OSAllocatedUnfairLock<ServedLists?>(initialState: nil)

    public static var current: ServedLists { inUse.withLock { $0 } ?? builtIn }

    static func use(_ lists: ServedLists) { inUse.withLock { $0 = lists } }

    /// Nil for an answer this version can't use: a list missing or of another shape, or no file types at all,
    /// which would refuse every upload.
    static func read(_ data: Data) -> ServedLists? {
        guard let lists = try? JSONDecoder().decode(ServedLists.self, from: data), !lists.fileFormats.isEmpty
        else { return nil }
        return lists
    }

    private init(_ constants: SharedConstants) {
        cardTypeLabels = constants.cardTypeLabels
        cardTypeAliases = constants.cardTypeAliases
        linkCategoryDoneVerbs = constants.linkCategoryDoneVerbs
        visualStyleAliases = constants.visualStyleAliases
        colorHueAliases = constants.colorHueAliases
        searchIsWords = constants.searchIsWords
        genericMimeTypes = constants.genericMimeTypes
        fileFormats = constants.fileFormats
    }
}
