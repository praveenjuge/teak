import Foundation
import Observation
import TeakCore

@MainActor @Observable
final class LibraryModel {
    let pager: CardPager

    var text = "" {
        didSet {
            guard text != oldValue else { return }
            if !text.isEmpty { typedText = text }
            scheduleSearch()
        }
    }
    var tokens: [SearchToken] = [] {
        didSet {
            if let hint = tokens.first(where: { $0.kind == .hint }) {
                tokens.removeAll { $0.kind == .hint }
                applyHint(hint)
                if tokens == oldValue { return }
            }
            if tokens != oldValue { selection = nil }
            reload()
        }
    }
    var filters = LibraryFilters.empty {
        didSet {
            if filters != oldValue { selection = nil }
            reload()
        }
    }
    var sort = LibrarySort.newest { didSet { reload() } }

    private(set) var selection: Set<String>?
    private(set) var isRunningBulkAction = false
    private(set) var isEmptyingTrash = false
    private(set) var trashCount: TrashCount?
    private(set) var pinned: [CardSummary] = []
    private(set) var status: StatusMessage?
    private(set) var hasHiddenCards = false

    private var favoriteOverrides: [String: Bool] = [:]
    private var hiddenIds: Set<String> = []
    @ObservationIgnored private let backend: TeakBackend
    @ObservationIgnored private var debouncedText = ""
    @ObservationIgnored private var typedText = ""
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var statusTask: Task<Void, Never>?
    @ObservationIgnored private var hiddenTask: Task<Void, Never>?
    @ObservationIgnored private var reportedSearch: LibraryQuery?

    init(backend: TeakBackend, spotlight: SpotlightIndexer, firstPage: FirstPageStore? = nil) {
        self.backend = backend
        pager = CardPager(backend: backend, store: firstPage)
        pager.onLoad = { [weak self, spotlight] cards, left in
            guard let self else { return }
            for card in cards where favoriteOverrides[card.id] == card.favorited {
                favoriteOverrides[card.id] = nil
            }
            for id in left { favoriteOverrides[id] = nil }
            spotlight.apply(cards, left: left, in: query)
            reportSearch()
        }
    }

    struct StatusMessage: Equatable, Identifiable {
        let id = UUID()
        let text: String
        let isError: Bool
        let isCardLimit: Bool
        var undo: (@MainActor () -> Void)?

        static func == (lhs: StatusMessage, rhs: StatusMessage) -> Bool { lhs.id == rhs.id }
    }

    var query: LibraryQuery { query(searching: debouncedText) }

    private func query(searching text: String) -> LibraryQuery {
        LibraryQuery(text: text, tokens: tokens, filters: filters, sort: sort)
    }

    var title: String {
        if let selection {
            return selection.isEmpty ? tr("native.library.selectCards") : tr("native.library.selectedCount", count: selection.count)
        }
        return query.title
    }

    var isTrash: Bool { query.isTrash }
    var isArchive: Bool { query.isArchive }

    var cards: [CardSummary] {
        guard !hiddenIds.isEmpty || !favoriteOverrides.isEmpty else { return pager.cards }
        return pager.cards.compactMap { card in
            guard !hiddenIds.contains(card.id) else { return nil }
            guard let favorite = favoriteOverrides[card.id] else { return card }
            if query.effectiveFilters.favoritesOnly, !favorite { return nil }
            var updated = card
            updated.isFavorited = favorite
            return updated
        }
    }

    var gridCards: [CardSummary] { showsPinnedRow ? cards.filter { !$0.pinned } : cards }

    var showsPinnedRow: Bool { !query.hasSearch && filters == .empty && sort == .newest }

    func start() {
        pager.load(query.searchArgs())
    }

    func reload() {
        favoriteOverrides = [:]
        hiddenIds = []
        hasHiddenCards = false
        pager.load(query.searchArgs())
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        // As on Android, only typing waits: clearing the field shows the library at once.
        guard !text.isEmpty else {
            guard !debouncedText.isEmpty else { return }
            debouncedText = ""
            return reload()
        }
        searchTask = Task {
            // A short pause starts the search out of sight; a longer one shows it, by then mostly read.
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            pager.readAhead(query(searching: text).searchArgs())
            try? await Task.sleep(for: .milliseconds(100))
            guard !Task.isCancelled else { return }
            debouncedText = text
            reload()
        }
    }

    /// Empties the field for a change that reloads the view itself.
    private func clearText() {
        debouncedText = ""
        text = ""
    }

    var semanticOutcome: String? {
        switch pager.similarity {
        case "pending": "pending"
        case "unavailable": "anchor_unavailable"
        default: nil
        }
    }

    private func reportSearch() {
        var search = query
        search.sort = .newest
        guard search.hasSearch else { return reportedSearch = nil }
        guard search != reportedSearch, !pager.isLoading, pager.error == nil else { return }
        reportedSearch = search
        PostHogReporting.capture(event: "search_performed", ["zero_result": cards.isEmpty, "result_count": cards.count])
    }

    func checkHiddenCards() {
        hiddenTask?.cancel()
        let query = query
        guard !query.hasSearch else { return hasHiddenCards = false }
        var args: QueryParams = [:]
        if let folder = query.filters.folder {
            args["folder"] = folder.id
        } else if query.filters.types.isEmpty, query.filters.hue == nil {
            args["view"] = query.isTrash ? "trash" : query.filters.archivedOnly ? "archive"
                : query.filters.favoritesOnly ? "favorites" : "all"
        } else {
            return hasHiddenCards = false
        }
        hiddenTask = Task { [backend] in
            let hidden = (try? await backend.send(V1.hiddenCards(args))) ?? false
            guard !Task.isCancelled else { return }
            hasHiddenCards = hidden
        }
    }

    private func applyHint(_ hint: SearchToken) {
        let next = SearchTokens.applying(hint, to: text.isEmpty ? typedText : text)
        Task { @MainActor [weak self] in self?.text = next }
    }

    func commitText() {
        var next = tokens
        for token in SearchTokens.parse(text) where !next.contains(where: { $0.id == token.id }) {
            if token.kind == .date { next.removeAll { $0.kind == .date } }
            next.append(token)
        }
        clearText()
        tokens = next
    }

    func useSuggestion(_ suggestion: String) {
        let next = query.respelled(suggestion)
        text = next.text
        debouncedText = next.text
        tokens = next.tokens
    }

    func filterByTag(_ tag: String) {
        var next = tokens.filter { $0.kind != .tag }
        next.append(SearchTokens.tag(tag))
        tokens = next
    }

    func filterByType(_ type: CardType) {
        filters = LibraryFilters(types: [type])
    }

    func open(_ folder: Folder?) {
        clearText()
        tokens = []
        filters = LibraryFilters(folder: folder.map(FolderScope.init))
    }

    /// Reads folders likely to be opened next, so they open with their cards.
    func prepare(_ folders: [Folder]) {
        pager.prefetch(folders.map { LibraryQuery(filters: LibraryFilters(folder: FolderScope($0)), sort: sort).searchArgs() })
    }

    func showArchive() {
        tokens = []
        filters = LibraryFilters(archivedOnly: true)
    }

    func moreLike(_ id: String, title: String?) {
        clearText()
        sort = .newest
        filters = .empty
        tokens = [SearchTokens.like(cardId: id, title: title)]
    }

    func clearFilters() {
        clearText()
        tokens = []
        filters = .empty
    }

    /// Back to the whole library with no cards in it, for the next person who signs in.
    func reset() {
        clearFilters()
        pinned = []
        pager.reset()
    }

    func shuffle() {
        let previous: Int? = if case let .shuffle(seed) = sort { seed } else { nil }
        sort = .shuffle(seed: ShuffleSeed.next(after: previous))
    }

    func refresh() async {
        await pager.refresh()
        guard !pager.isStale, !Task.isCancelled else { return }
        favoriteOverrides = [:]
        hiddenIds = []
    }

    func show(_ text: String, isError: Bool = false, isCardLimit: Bool = false, undo: (@MainActor () -> Void)? = nil) {
        statusTask?.cancel()
        let message = StatusMessage(text: text, isError: isError, isCardLimit: isCardLimit, undo: undo)
        status = message
        statusTask = Task {
            try? await Task.sleep(for: .seconds(isError ? 5 : undo == nil ? 3 : 10))
            if status?.id == message.id { status = nil }
        }
    }

    func show(_ error: any Error) {
        let teak = error as? TeakError
        show(error.teakMessage, isError: true, isCardLimit: teak?.isCardLimit == true)
        PostHogReporting.capture(error)
    }

    func dismissStatus() {
        status = nil
    }

    func setFavorite(_ card: CardSummary, _ favorite: Bool) async -> Bool {
        favoriteOverrides[card.id] = favorite
        do {
            _ = try await backend.send(V1.setFavorite(card.id, favorite))
            return true
        } catch {
            favoriteOverrides[card.id] = card.favorited
            show(error)
            return false
        }
    }

    @discardableResult
    func moveToTrash(_ id: String) async -> Bool {
        hiddenIds.insert(id)
        do {
            try await write(.moveToTrash, id)
            showTrashed(id)
            return true
        } catch {
            hiddenIds.remove(id)
            show(error)
            return false
        }
    }

    func showTrashed(_ id: String) {
        show(tr("native.library.toast.trashed")) { [weak self] in
            Task { await self?.undoTrash(id) }
        }
    }

    private func undoTrash(_ id: String) async {
        dismissStatus()
        do {
            try await write(.restore, id)
            hiddenIds.remove(id)
        } catch {
            show(tr("native.card.failed.restore"), isError: true)
        }
    }

    func restore(_ id: String) async -> Bool {
        await hide(id, success: tr("native.library.toast.restored")) {
            try await self.write(.restore, id)
        }
    }

    private func write(_ change: CardFieldChange, _ id: String) async throws {
        _ = try await backend.send(change.request(cardId: id))
    }

    func followTrashCount() async {
        trashCount = nil
        guard isTrash else { return }
        do {
            for try await value in backend.subscribe(V1.trashCount) { trashCount = value }
        } catch {}
    }

    func followPinned() async {
        pinned = []
        guard showsPinnedRow else { return }
        do {
            for try await page in backend.subscribe(V1.listCards(["q": "is:pinned"])) { pinned = page.items }
        } catch {}
    }

    func setPinned(_ card: CardSummary, _ pin: Bool) async {
        do {
            _ = try await backend.send(V1.setPinned(card.id, pin))
        } catch let error as TeakError {
            show(error)
        } catch {
            show(tr(pin ? "native.actions.pinFailed" : "native.actions.unpinFailed"), isError: true)
        }
    }

    var canEmptyTrash: Bool { isTrash && !isEmptyingTrash && (trashCount.map { $0.count > 0 } ?? !cards.isEmpty) }

    var emptyTrashMessage: String { EmptyTrash.message(count: trashCount.map { Int($0.count) } ?? cards.count, more: trashCount?.more ?? false) }

    func emptyTrash() async {
        guard canEmptyTrash else { return }
        isEmptyingTrash = true
        defer { isEmptyingTrash = false }
        let shown = cards.map(\.id)
        do {
            let result = try await backend.send(V1.emptyTrash)
            hiddenIds.formUnion(shown)
            show(EmptyTrash.done(result))
        } catch {
            show(EmptyTrash.failure(error), isError: true)
        }
    }

    func deleteForever(_ id: String) async -> Bool {
        await hide(id, success: tr("native.library.toast.deletedForever")) {
            _ = try await self.backend.send(V1.deleteCard(id, permanent: true))
        }
    }

    @discardableResult
    func setArchived(_ id: String, _ archived: Bool) async -> Bool {
        let action: BulkCardAction = archived ? .archive : .unarchive
        let leavesView = archived != isArchive
        if leavesView { hiddenIds.insert(id) }
        do {
            try await updateArchive(id, archived)
            show(action.done(1)) { [weak self] in
                Task { await self?.undoArchive(id, archived) }
            }
            return true
        } catch {
            hiddenIds.remove(id)
            show(error)
            return false
        }
    }

    private func undoArchive(_ id: String, _ archived: Bool) async {
        dismissStatus()
        do {
            try await updateArchive(id, !archived)
            hiddenIds.remove(id)
        } catch {
            show(error)
        }
    }

    func updateArchive(_ id: String, _ archived: Bool) async throws {
        _ = try await backend.send(V1.setArchived(id, archived))
    }

    func refreshDetails(_ id: String) async {
        do {
            _ = try await backend.send(V1.refreshCard(id))
            show(tr("native.card.notice.refreshing"))
        } catch {
            show(tr("native.card.failed.refresh"), isError: true)
        }
    }

    private func hide(_ id: String, success: String, _ operation: () async throws -> Void) async -> Bool {
        hiddenIds.insert(id)
        do {
            try await operation()
            show(success)
            return true
        } catch {
            hiddenIds.remove(id)
            show(error)
            return false
        }
    }

    var isSelecting: Bool { selection != nil }

    func beginSelection(with id: String? = nil) {
        selection = id.map { [$0] } ?? []
    }

    func toggleSelection(_ id: String) {
        var next = selection ?? []
        if next.contains(id) { next.remove(id) } else { next.insert(id) }
        selection = next
    }

    func selectAll() {
        selection = Set(cards.map(\.id))
    }

    func endSelection() {
        selection = nil
    }

    var selectedCards: [CardSummary] {
        guard let selection else { return [] }
        return cards.filter { selection.contains($0.id) }
    }

    private func leavesView(_ action: BulkCardAction) -> Bool {
        switch action {
        case .archive: !isArchive
        case .unarchive: isArchive
        case .delete, .restore: true
        case .unfavorite: query.effectiveFilters.favoritesOnly
        default: false
        }
    }

    func run(_ action: BulkCardAction, tags: [String] = [], folder: Folder? = nil) async {
        let ids = selectedCards.map(\.id)
        guard !ids.isEmpty, !isRunningBulkAction else { return }
        isRunningBulkAction = true
        defer { isRunningBulkAction = false }
        let (updated, failed) = await apply(action, ids: ids, tags: tags, folder: folder)
        endSelection()
        let message = action.message(updated: updated.count, failed: failed.count, folder: folder?.name)
        if updated.isEmpty {
            show(message, isError: true)
        } else if let undo = action.undo {
            show(message, isError: !failed.isEmpty) { [weak self] in
                Task { await self?.undoBulk(undo, ids: updated) }
            }
        } else {
            show(message, isError: !failed.isEmpty)
        }
    }

    private func undoBulk(_ action: BulkCardAction, ids: [String]) async {
        dismissStatus()
        let (_, failed) = await apply(action, ids: ids)
        if !failed.isEmpty { show(action.failure, isError: true) }
        hiddenIds.subtract(ids)
        for id in ids { favoriteOverrides[id] = nil }
    }

    private func apply(_ action: BulkCardAction, ids: [String], tags: [String] = [],
                       folder: Folder? = nil) async -> (updated: [String], failed: [String]) {
        let leaves = leavesView(action)
        if leaves { hiddenIds.formUnion(ids) }
        if action == .favorite || action == .unfavorite {
            for id in ids { favoriteOverrides[id] = action == .favorite }
        }
        var updated: [String] = []
        var failed: [String] = []
        for chunk in BulkCardAction.chunks(ids) {
            do {
                let (done, notDone) = try await Self.send(action, chunk, tags: tags, folder: folder, backend: backend)
                updated += done
                failed += notDone
            } catch {
                failed += chunk
            }
        }
        for id in failed {
            hiddenIds.remove(id)
            favoriteOverrides[id] = nil
        }
        return (updated, failed)
    }

    private static func send(_ action: BulkCardAction, _ ids: [String], tags: [String], folder: Folder?,
                             backend: TeakBackend) async throws -> (updated: [String], failed: [String]) {
        if action == .addToFolder, let folder {
            let result = try await backend.send(V1.addCards(ids, to: folder.id))
            return (result.updatedIds, result.failedIds)
        }
        let operation = V1Wire.BulkCardOperation(rawValue: action == .unfavorite ? "favorite" : action.rawValue)
        let items: [JSONObject] = ids.map { id in
            var item: JSONObject = ["cardId": .string(id)]
            if action == .favorite || action == .unfavorite { item["isFavorited"] = .bool(action == .favorite) }
            if !tags.isEmpty { item["tags"] = .array(tags.map(JSONValue.string)) }
            return item
        }
        let result = try await backend.send(V1.bulk(operation, items))
        return (result.updatedIds, result.failedIds)
    }

    func deleteSelectedForever() async {
        let chosen = selectedCards
        guard !chosen.isEmpty, !isRunningBulkAction else { return }
        isRunningBulkAction = true
        defer { isRunningBulkAction = false }
        var failed = 0
        for card in chosen {
            hiddenIds.insert(card.id)
            do {
                _ = try await backend.send(V1.deleteCard(card.id, permanent: true))
            } catch {
                failed += 1
                hiddenIds.remove(card.id)
            }
        }
        endSelection()
        let done = chosen.count - failed
        if done == 0 {
            show(tr("native.bulk.failed.deleteForever"), isError: true)
        } else {
            show(BulkCardAction.partial(tr("native.bulk.done.deleteForever", count: done), failed: failed), isError: failed > 0)
        }
    }
}
