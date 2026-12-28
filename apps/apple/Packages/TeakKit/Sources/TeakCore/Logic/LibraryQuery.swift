import Foundation

public struct FolderScope: Hashable, Sendable {
    public let id: String
    public var name: String
    public var isSmart: Bool
    public var query: String?

    public init(id: String, name: String, isSmart: Bool = false, query: String? = nil) {
        self.id = id
        self.name = name
        self.isSmart = isSmart
        self.query = query
    }

    public init(_ folder: Folder) {
        self.init(id: folder.id, name: folder.name, isSmart: folder.isSmart, query: folder.isSmart ? folder.query : nil)
    }
}

public enum LibrarySort: Hashable, Sendable {
    case newest, oldest, title, site, updated, opened, shuffle(seed: Int)

    /// Every order the sort menu offers, in its order; Shuffle draws its seed when picked.
    public static let menu: [LibrarySort] = [.newest, .oldest, .title, .site, .updated, .opened, .shuffle(seed: 0)]

    public var label: String {
        switch self {
        case .newest: tr("native.filters.sort.newest")
        case .oldest: tr("native.filters.sort.oldest")
        case .title: tr("native.filters.sort.title")
        case .site: tr("native.filters.sort.site")
        case .updated: tr("native.filters.sort.updated")
        case .opened: tr("native.filters.sort.opened")
        case .shuffle: tr("native.filters.sort.shuffle")
        }
    }

    /// The same order, whatever its shuffle seed.
    public func sameKind(as other: LibrarySort) -> Bool { isShuffle ? other.isShuffle : self == other }

    public var isShuffle: Bool { if case .shuffle = self { true } else { false } }

    var args: QueryParams {
        switch self {
        case .newest: [:]
        case .oldest: ["sort": "oldest"]
        case .title: ["sort": "title"]
        case .site: ["sort": "site"]
        case .updated: ["sort": "updated"]
        case .opened: ["sort": "opened"]
        case let .shuffle(seed): ["sort": "shuffle", "shuffleSeed": String(seed)]
        }
    }
}

public struct LibraryFilters: Hashable, Sendable {
    public var favoritesOnly = false
    public var trashOnly = false { didSet { if trashOnly { archivedOnly = false } } }
    public var archivedOnly = false { didSet { if archivedOnly { trashOnly = false } } }
    public var types: [CardType] = []
    public var hue: ColorHue?
    public var folder: FolderScope?

    public init(favoritesOnly: Bool = false, trashOnly: Bool = false, archivedOnly: Bool = false, types: [CardType] = [],
                hue: ColorHue? = nil, folder: FolderScope? = nil) {
        self.favoritesOnly = favoritesOnly
        self.trashOnly = trashOnly
        self.archivedOnly = archivedOnly
        self.types = types
        self.hue = hue
        self.folder = folder
    }

    public static let empty = LibraryFilters()

    public var isActive: Bool { favoritesOnly || trashOnly || archivedOnly || !types.isEmpty || hue != nil || folder != nil }

    public func togglingType(_ type: CardType) -> LibraryFilters {
        var next = self
        if let index = next.types.firstIndex(of: type) { next.types.remove(at: index) } else { next.types.append(type) }
        return next
    }

    public var title: String {
        if trashOnly { return tr("native.filters.trash") }
        if let folder { return folder.name }
        if archivedOnly { return tr("native.filters.archive") }
        let type = types.count == 1 ? types[0] : nil
        if favoritesOnly { return type?.favoritesTitle ?? tr("native.filters.favorites") }
        if let type { return type.plural }
        if let hue { return hue.label }
        return isHome ? tr("native.filters.home") : tr("native.filters.filtered")
    }

    var isHome: Bool { !trashOnly && folder == nil && !archivedOnly && !favoritesOnly && types.isEmpty && hue == nil }
}

public struct SearchToken: Identifiable, Hashable, Sendable {
    /// `hint` is a suggestion that writes into the search text when picked,
    /// such as `-tag:` or `OR`; it never stays a token.
    public enum Kind: String, Sendable { case keyword, date, type, tag, style, hue, hex, favorites, trash, qualifier, hint }

    public let kind: Kind
    public let value: String
    public let label: String
    public var range: CreatedAtRange?
    /// For `.qualifier`: what it filters by. `value` is its search text.
    public var qualifier: SearchQualifier?

    public init(kind: Kind, value: String, label: String, range: CreatedAtRange? = nil, qualifier: SearchQualifier? = nil) {
        self.kind = kind
        self.value = value
        self.label = label
        self.range = range
        self.qualifier = qualifier
    }

    public var id: String { "\(kind.rawValue):\(value)" }

    public var symbol: String {
        switch kind {
        case .keyword: "search"
        case .date: "calendar"
        case .type: CardType(rawValue: value)?.symbol ?? "layout-grid"
        case .tag: "hash"
        case .style: "sparkles"
        case .hue: "palette"
        case .hex: "pipette"
        case .favorites: "heart"
        case .trash: "trash"
        case .qualifier: qualifierSymbol
        case .hint: value.hasPrefix("-") ? "circle-minus" : value.hasPrefix("OR") ? "split" : "list-filter"
        }
    }

    private var qualifierSymbol: String {
        guard let qualifier else { return "list-filter" }
        switch qualifier.key {
        case .is:
            switch SearchIsValue(rawValue: qualifier.value) {
            case .archived: return "archive"
            case .done: return "circle-check"
            case .todo: return "circle"
            case .pinned: return "pin"
            case .gone: return "circle-x"
            default: return "heart"
            }
        case .like: return "sparkles"
        case .site: return "globe"
        case .mood: return "aperture"
        case .price: return "banknote"
        case .text: return "scan-text"
        case .folder: return "folder"
        case .tag: return "hash"
        case .type: return CardType(rawValue: qualifier.value)?.symbol ?? "layout-grid"
        }
    }
}

public enum SearchTokens {
    public static func tag(_ name: String) -> SearchToken {
        SearchToken(kind: .tag, value: name, label: name)
    }

    public static func token(for qualifier: SearchQualifier, likeTitle: String? = nil) -> SearchToken {
        switch qualifier.key {
        case .tag: return tag(qualifier.value)
        case .type: return SearchToken(kind: .type, value: qualifier.value, label: CardType(rawValue: qualifier.value)?.label ?? qualifier.value)
        case .is where qualifier.value == SearchIsValue.fav.rawValue:
            return SearchToken(kind: .favorites, value: "favorites", label: tr("native.filters.favorites"))
        default:
            let chip = SearchQualifiers.chip(qualifier, likeTitle: likeTitle)
            let label = qualifier.key == .is ? chip.label : tr("native.filters.chips.titled", chip.title, chip.label)
            return SearchToken(kind: .qualifier, value: SearchQualifiers.format(qualifier), label: label, qualifier: qualifier)
        }
    }

    public static func like(cardId: String, title: String?) -> SearchToken {
        token(for: SearchQualifier(.like, cardId), likeTitle: title)
    }

    private static let showOptions: [(SearchIsValue, [String])] = [
        (.archived, ["archived", "archive"]), (.done, ["done", "completed", "finished"]), (.todo, ["todo", "to-do"]),
    ]

    public static func classify(_ input: String, now: Date = Date(), timeZone: TimeZone = .current) -> SearchToken {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = trimmed.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
        if ["fav", "favs", "favorites", "favourite", "favourites"].contains(value) {
            return SearchToken(kind: .favorites, value: "favorites", label: tr("native.filters.favorites"))
        }
        if ["trash", "deleted", "bin", "recycle", "trashed"].contains(value) {
            return SearchToken(kind: .trash, value: "trash", label: tr("native.filters.trash"))
        }
        let parsed = SearchQualifiers.parse(trimmed)
        if parsed.qualifiers.count == 1, parsed.terms.isEmpty, parsed.phrases.isEmpty {
            return token(for: parsed.qualifiers[0])
        }
        if let date = TimeSearch.parse(value, now: now, timeZone: timeZone) {
            return SearchToken(kind: .date, value: value, label: date.label, range: date.range)
        }
        if let type = CardType(rawValue: value) {
            return SearchToken(kind: .type, value: value, label: type.label)
        }
        let lists = ServedLists.current
        let edges = CharacterSet(charactersIn: SharedConstants.shared.searchTokenTrimCharacters)
        let word = value.trimmingCharacters(in: edges)
        let facet = word.filter { $0.isLetter || $0.isNumber }
        if let style = lists.visualStyleAliases[facet] {
            return SearchToken(kind: .style, value: style, label: VisualStyle.label(style))
        }
        if let hue = lists.colorHueAliases[facet], let bucket = ColorHue(hue) {
            return SearchToken(kind: .hue, value: hue, label: bucket.label)
        }
        let hex = word.hasPrefix("#") ? String(word.dropFirst()) : word
        if isHex(hex), word.hasPrefix("#") || hex.count == 6 {
            let rgb = hex.count <= 4 ? hex.prefix(3).map { "\($0)\($0)" }.joined() : String(hex.prefix(6))
            let full = rgb.uppercased()
            return SearchToken(kind: .hex, value: "#" + full, label: "#" + full)
        }
        return SearchToken(kind: .keyword, value: trimmed, label: trimmed)
    }

    public static func parse(_ input: String, now: Date = Date(), timeZone: TimeZone = .current) -> [SearchToken] {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        guard !SearchQualifiers.hasOperators(trimmed) else { return [keyword(trimmed)] }
        var tokens: [SearchToken] = []
        var kept: [String] = []
        var keptAt: Int?
        func keep(_ source: String) {
            if keptAt == nil { keptAt = tokens.count }
            kept.append(source)
        }
        let raws = SearchQualifiers.tokenize(trimmed)
        var run: [SearchQualifiers.RawToken] = []
        func flush() {
            for word in words(run, now: now, timeZone: timeZone) {
                switch word {
                case let .token(token): tokens.append(token)
                case let .kept(source): keep(source)
                }
            }
            run = []
        }
        for raw in raws {
            if raw.quoted {
                flush()
                keep(raw.source)
            } else if let qualifier = SearchQualifiers.parse(raw.text).qualifiers.first, !raw.text.hasPrefix("#") {
                flush()
                if let token = lifted(qualifier) { tokens.append(token) } else { keep(raw.source) }
            } else {
                run.append(raw)
            }
        }
        flush()
        if let keptAt { tokens.insert(keyword(kept.joined(separator: " ")), at: keptAt) }
        return tokens
    }

    private static func keyword(_ text: String) -> SearchToken {
        SearchToken(kind: .keyword, value: text, label: text)
    }

    private static func lifted(_ qualifier: SearchQualifier) -> SearchToken? {
        switch qualifier.key {
        case .type: token(for: qualifier)
        case .is where [SearchIsValue.fav.rawValue, SearchIsValue.archived.rawValue].contains(qualifier.value): token(for: qualifier)
        default: nil
        }
    }

    private enum Word { case token(SearchToken), kept(String) }

    private static let liftedKinds: Set<SearchToken.Kind> = [.date, .type, .style, .hue, .hex, .favorites, .trash]

    private static func words(_ input: [SearchQualifiers.RawToken], now: Date, timeZone: TimeZone) -> [Word] {
        let punctuation = CharacterSet(charactersIn: ",.;:!?()[]{}\"'")
        let words = input.map { $0.text.trimmingCharacters(in: punctuation) }
        var result: [Word] = []
        var index = 0
        while index < words.count {
            var matched: (SearchToken, Int)?
            for length in stride(from: min(9, words.count - index), through: 2, by: -1) {
                let phrase = words[index..<(index + length)].joined(separator: " ")
                if let date = TimeSearch.parse(phrase, now: now, timeZone: timeZone) {
                    matched = (SearchToken(kind: .date, value: phrase.lowercased(), label: date.label, range: date.range), length)
                    break
                }
            }
            if let (token, length) = matched {
                result.append(.token(token))
                index += length
            } else {
                let token = classify(words[index], now: now, timeZone: timeZone)
                result.append(liftedKinds.contains(token.kind) ? .token(token) : .kept(input[index].source))
                index += 1
            }
        }
        return result
    }

    public static func splitDate(_ text: String, now: Date = Date(), timeZone: TimeZone = .current)
        -> (filter: TimeFilter, rest: String)? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !SearchQualifiers.hasOperators(trimmed) else { return nil }
        if let whole = TimeSearch.parse(trimmed, now: now, timeZone: timeZone) { return (whole, "") }
        let raws = SearchQualifiers.tokenize(trimmed)
        let punctuation = CharacterSet(charactersIn: ",.;:!?()[]{}\"'")
        for start in raws.indices {
            for length in stride(from: min(9, raws.count - start), through: 1, by: -1) {
                let slice = raws[start..<(start + length)]
                guard !slice.contains(where: \.quoted) else { continue }
                let phrase = slice.map { $0.text.trimmingCharacters(in: punctuation) }.joined(separator: " ")
                if length == 1, phrase.contains(":") || phrase.allSatisfy(\.isNumber) {
                    continue
                }
                if let filter = TimeSearch.parse(phrase, now: now, timeZone: timeZone) {
                    let rest = (raws[..<start] + raws[(start + length)...]).map(\.source).joined(separator: " ")
                    return (filter, rest)
                }
            }
        }
        return nil
    }

    public static func suggestions(for text: String, now: Date = Date(), timeZone: TimeZone = .current) -> [SearchToken] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let operators = SearchQualifiers.hasOperators(trimmed)
        var tokens = operators ? [] : parse(trimmed, now: now, timeZone: timeZone).filter { $0.kind != .keyword }
        func add(_ token: SearchToken) {
            if !tokens.contains(where: { $0.id == token.id }) { tokens.append(token) }
        }
        let before = SearchQualifiers.currentWord(text).before
        let asChip = before.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        func value(_ qualifier: SearchQualifier) -> SearchToken {
            let chip = token(for: qualifier)
            return asChip ? chip : SearchToken(kind: .hint, value: SearchQualifiers.format(qualifier) + " ", label: chip.label)
        }
        for suggestion in SearchSuggestions.build(for: text) {
            if suggestion.complete, suggestion.group != "Exclude",
               let qualifier = SearchQualifiers.parse(suggestion.insert).qualifiers.first {
                add(value(qualifier))
            } else {
                add(hint(suggestion))
            }
        }
        let last = trimmed.split(whereSeparator: \.isWhitespace).last.map { $0.lowercased() } ?? ""
        if !operators, !last.contains(":"), last.count >= 2 {
            for (option, words) in showOptions where words.contains(where: { $0.hasPrefix(last) }) {
                add(value(SearchQualifier(.is, option.rawValue)))
            }
        }
        return tokens
    }

    private static func hint(_ suggestion: SearchSuggestion) -> SearchToken {
        let label = if let detail = suggestion.detail {
            tr("native.search.suggestion", suggestion.label, detail)
        } else if suggestion.group == "Exclude" {
            tr("native.search.exclude", suggestion.label)
        } else {
            suggestion.label
        }
        return SearchToken(kind: .hint, value: suggestion.insert + (suggestion.complete ? " " : ""), label: label)
    }

    public static func applying(_ hint: SearchToken, to text: String) -> String {
        SearchQualifiers.currentWord(text).before + hint.value
    }

    private static func isHex(_ value: String) -> Bool {
        [3, 4, 6, 8].contains(value.count) && value.allSatisfy(\.isHexDigit)
    }
}

public struct LibraryQuery: Hashable, Sendable {
    public var text: String
    public var tokens: [SearchToken]
    public var filters: LibraryFilters
    public var sort: LibrarySort

    public init(text: String = "", tokens: [SearchToken] = [], filters: LibraryFilters = .empty, sort: LibrarySort = .newest) {
        self.text = text
        self.tokens = tokens
        self.filters = filters
        self.sort = sort
    }

    public var effectiveFilters: LibraryFilters {
        var result = filters
        for token in tokens {
            switch token.kind {
            case .favorites: result.favoritesOnly = true
            case .trash: result.trashOnly = true
            case .type:
                if let type = CardType(rawValue: token.value), !result.types.contains(type) { result.types.append(type) }
            case .hue:
                if result.hue == nil { result.hue = ColorHue(token.value) }
            default: break
            }
        }
        return result
    }

    public var isTrash: Bool { effectiveFilters.trashOnly }

    public var isArchive: Bool {
        !isTrash && (filters.archivedOnly || parsedSearch.has(.archived)
            || filters.folder?.query.map { SearchQualifiers.parse($0).has(.archived) } == true)
    }

    public func timeFilter(now: Date = Date(), timeZone: TimeZone = .current) -> TimeFilter? {
        SearchTokens.splitDate(text, now: now, timeZone: timeZone)?.filter
    }

    public var hasSearch: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !tokens.isEmpty }
    public var isNarrowed: Bool { hasSearch || filters.isActive }

    public var title: String {
        let effective = effectiveFilters
        let narrowing = tokens.contains { [.keyword, .tag, .style, .hex, .date, .qualifier].contains($0.kind) }
        return effective.isHome && narrowing ? tr("native.filters.filtered") : effective.title
    }

    public func searchText(now: Date = Date(), timeZone: TimeZone = .current) -> String? {
        searchParts(now: now, timeZone: timeZone).words
    }

    /// The typed text and tokens with the words the API's `suggestion` corrected.
    public func respelled(_ suggestion: String) -> (text: String, tokens: [SearchToken]) {
        let sent = (searchText() ?? "").split(whereSeparator: \.isWhitespace).map(String.init)
        let corrected = suggestion.split(whereSeparator: \.isWhitespace).map(String.init)
        guard sent.count == corrected.count else { return (text, tokens) }
        let swaps = Dictionary(zip(sent, corrected), uniquingKeysWith: { first, _ in first })
        func respell(_ words: String) -> String {
            words.split(separator: " ", omittingEmptySubsequences: false)
                .map { swaps[String($0)] ?? String($0) }.joined(separator: " ")
        }
        return (respell(text), tokens.map { token in
            guard token.kind == .keyword else { return token }
            return SearchToken(kind: .keyword, value: respell(token.value), label: respell(token.label))
        })
    }

    private var parsedSearch: ParsedSearchQuery { SearchQualifiers.parse(searchText() ?? "") }

    public var revealsHiddenCards: Bool { parsedSearch.tags.contains(where: HiddenTags.isHidden) }

    public var likeCardId: String? { parsedSearch.likeCardId }

    public var wantsSemanticResults: Bool {
        guard !isTrash else { return false }
        let parsed = parsedSearch
        return !parsed.text.isEmpty || parsed.likeCardId != nil || parsed.mood != nil
    }

    private func searchParts(now: Date, timeZone: TimeZone) -> (words: String?, range: CreatedAtRange?) {
        var words: [String] = []
        var range: CreatedAtRange?
        for token in tokens {
            switch token.kind {
            case .keyword, .qualifier: words.append(token.value)
            case .tag: words.append(SearchQualifiers.format(SearchQualifier(.tag, SearchQualifiers.tagKey(token.value))))
            case .date where range == nil: range = token.range
            default: break
            }
        }
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty {
            if range == nil, let date = SearchTokens.splitDate(typed, now: now, timeZone: timeZone) {
                range = date.filter.range
                words.append(date.rest)
            } else {
                words.append(typed)
            }
        }
        let joined = SearchQualifiers.join(words)
        return (joined.isEmpty ? nil : joined, range)
    }

    /// The query `GET /v1/cards` reads this view with.
    public func searchArgs(now: Date = Date(), timeZone: TimeZone = .current) -> QueryParams {
        let effective = effectiveFilters
        var args = sort.args
        if effective.favoritesOnly { args["favorited"] = "true" }
        if effective.trashOnly { args["trashed"] = "true" }
        if effective.archivedOnly, !effective.trashOnly { args["archived"] = "only" }
        if let folder = effective.folder { args["folder"] = folder.id }
        args[all: "type"] = effective.types.map(\.rawValue)

        var hues = filters.hue.map { [$0.id] } ?? []
        var styles: [String] = []
        var hexes: [String] = []
        for token in tokens {
            switch token.kind {
            case .hue where !hues.contains(token.value): hues.append(token.value)
            case .style where !styles.contains(token.value): styles.append(token.value)
            case .hex where !hexes.contains(token.value): hexes.append(token.value)
            default: break
            }
        }
        let (words, range) = searchParts(now: now, timeZone: timeZone)
        args[all: "hue"] = hues
        args[all: "style"] = styles
        args[all: "hex"] = hexes
        if let range {
            args["createdAfter"] = Self.milliseconds(range.lowerBound)
            args["createdBefore"] = Self.milliseconds(range.upperBound - 1)
        }
        if let words { args["q"] = words }
        return args
    }

    /// The view a Revisit deck is dealt from: the same search as `searchArgs`, without its order.
    func revisitView(now: Date, timeZone: TimeZone) -> V1Wire.DealRevisitDeckBody {
        let args = searchArgs(now: now, timeZone: timeZone)
        func all(_ name: String) -> [String]? {
            let values = args[all: name]
            return values.isEmpty ? nil : values
        }
        let range = searchParts(now: now, timeZone: timeZone).1
        return V1Wire.DealRevisitDeckBody(
            q: args["q"], type: all("type")?.compactMap { V1Wire.CardType(rawValue: $0) },
            favorited: args["favorited"] == nil ? nil : true, style: all("style"), hue: all("hue"), hex: all("hex"),
            savedFrom: range?.lowerBound, savedTo: range?.upperBound, folder: args["folder"])
    }

    private static func milliseconds(_ value: Double) -> String {
        String(Int64(value.rounded(.down)))
    }

    public var smartFolderQuery: String? {
        guard !isTrash else { return nil }
        let effective = effectiveFilters
        var parts = effective.types.map { SearchQualifiers.format(SearchQualifier(.type, $0.rawValue)) }
        if effective.favoritesOnly { parts.append("is:fav") }
        if effective.archivedOnly { parts.append("is:archived") }
        if let words = searchText() { parts.append(words) }
        let query = SearchQualifiers.join(parts)
        return query.isEmpty ? nil : query
    }

    public var smartFolderDropsFilters: Bool {
        filters.hue != nil || tokens.contains { [.hue, .style, .hex, .date].contains($0.kind) } || timeFilter() != nil
    }

    public var suggestedSmartFolderName: String {
        let effective = effectiveFilters
        var parts = effective.types.map(\.plural)
        if effective.favoritesOnly { parts.append(tr("native.filters.is.fav")) }
        if effective.archivedOnly { parts.append(tr("native.filters.is.archived")) }
        for token in tokens where [.keyword, .tag, .qualifier].contains(token.kind) { parts.append(token.label) }
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty { parts.append(typed) }
        let name = parts.joined(separator: " \u{00B7} ")
        let capitalized = name.prefix(1).uppercased() + name.dropFirst()
        return String(capitalized.prefix(300))
    }

    public func emptyState(now: Date = Date(), timeZone: TimeZone = .current) -> (title: String, message: String, symbol: String) {
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let parsed = parsedSearch
        if typed.isEmpty, tokens.isEmpty, effectiveFilters.trashOnly {
            return (tr("native.filters.empty.trashTitle"), tr("native.filters.empty.trashMessage"), "trash")
        }
        if let folder = filters.folder, typed.isEmpty, tokens.isEmpty {
            return folder.isSmart
                ? (tr("native.filters.empty.noMatches"), tr("native.filters.empty.smartFolderMessage"), "folder-search")
                : (tr("native.filters.empty.folderTitle"), tr("native.filters.empty.folderMessage"), "folder")
        }
        if typed.isEmpty, tokens.isEmpty, filters.archivedOnly {
            return (tr("native.filters.empty.archiveTitle"), tr("native.filters.empty.archiveMessage"), "archive")
        }
        if parsed.likeCardId != nil {
            return (tr("native.filters.empty.similarTitle"), "", "sparkles")
        }
        if parsed.has(.todo) {
            return (tr("native.filters.empty.todoTitle"), "", "circle-check")
        }
        if typed.isEmpty, tokens.isEmpty, filters.isActive {
            return (tr("native.filters.empty.noMatches"), tr("native.filters.empty.filtersMessage"),
                    "list-filter")
        }
        let title = typed.isEmpty ? tr("native.filters.empty.noMatches") : tr("native.filters.empty.noResults", typed)
        if timeFilter(now: now, timeZone: timeZone) != nil, tokens.isEmpty {
            return (title, tr("native.filters.empty.noCardsFrom"), "search")
        }
        return (title, tr("native.filters.empty.checkSpelling"), "search")
    }
}
