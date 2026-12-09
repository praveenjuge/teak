import SwiftUI
import TeakCore
import TeakUI

struct LibraryView: View {
    @Bindable var library: LibraryModel
    let namespace: Namespace.ID
    @Environment(AppModel.self) private var app
    @Environment(AppRouter.self) private var router
    private var services: AppServices { AppServices.shared }
    @State private var width = 0.0
    @State private var fold: ClosedRange<Double>?
    @State private var editing: CardRoute?
    @State private var exporting: CardFile?
    @State private var confirmingEmptyTrash = false
    @State private var confirmingDeleteForever: CardSummary?
    @State private var confirmingBulkDelete = false
    @State private var addingTags = false
    @State private var bulkTags = ""
    @State private var pickingFolder = false
    @State private var folderPrompt: FolderPrompt?
    @State private var revisiting = false
    @FocusState private var focusedCard: String?

    var body: some View {
        GeometryReader { proxy in
            let currentFold = Self.fold(in: proxy)
            content
                .onAppear {
                    width = proxy.size.width
                    fold = currentFold
                }
                .onChange(of: proxy.size.width) { _, newWidth in width = newWidth }
                .onChange(of: currentFold) { _, newFold in
                    withAnimation(.smooth) { fold = newFold }
                }
        }
            .navigationTitle(library.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.large)
            #endif
            .searchable(text: $library.text, tokens: $library.tokens,
                        placement: searchPlacement, prompt: tr("native.library.search")) { token in
                Label(token.label, systemImage: token.symbol)
            }
            #if os(iOS)
            // Searches are mostly lowercase qualifiers and tags: `is:todo`, not `Is:todo`.
            .textInputAutocapitalization(.never)
            #endif
            // Suggestions, not suggested tokens: iOS shows those only while the field is empty.
            .searchSuggestions {
                ForEach(suggestions) { token in
                    Label(token.label, systemImage: token.symbol).searchCompletion(token)
                }
            }
            .onSubmit(of: .search) { library.commitText() }
            .toolbar { toolbar }
            .overlay(alignment: .bottom) { bottomOverlay }
            .task { library.start() }
            .task(id: library.isTrash) { await library.followTrashCount() }
            .task(id: library.showsPinnedRow) { await library.followPinned() }
            .sheet(item: $editing) { route in CardEditView(cardId: route.id) }
            .fileExporter(isPresented: Binding(presenting: $exporting), item: exporting,
                          contentTypes: exporting.map { [$0.contentType] } ?? [],
                          defaultFilename: exporting?.fileName) { result in
                if case .failure = result { library.show(tr("native.card.failed.download"), isError: true) }
                exporting = nil
            }
            .confirmationDialog(tr("native.trash.emptyTitle"), isPresented: $confirmingEmptyTrash) {
                Button(tr("native.trash.empty"), role: .destructive) { Task { await library.emptyTrash() } }
                Button(tr("common.cancel"), role: .cancel) {}
            } message: {
                Text(library.emptyTrashMessage)
            }
            .confirmationDialog(tr("native.card.deleteForever.title"), isPresented: Binding(presenting: $confirmingDeleteForever),
                                presenting: confirmingDeleteForever) { card in
                Button(tr("native.actions.deleteForever"), role: .destructive) { Task { await library.deleteForever(card.id) } }
                Button(tr("common.cancel"), role: .cancel) { confirmingDeleteForever = nil }
            } message: { _ in
                Text(tr("native.card.deleteForever.message"))
            }
            .confirmationDialog(tr("native.card.deleteForever.title"), isPresented: $confirmingBulkDelete) {
                Button(tr("native.actions.deleteForever"), role: .destructive) { Task { await library.deleteSelectedForever() } }
            } message: {
                Text(tr("native.bulk.deleteForeverMessage", count: library.selection?.count ?? 0))
            }
            .alert(tr("native.bulk.addTagsTitle", count: library.selection?.count ?? 0), isPresented: $addingTags) {
                TextField(tr("native.bulk.tagsPlaceholder"), text: $bulkTags)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                Button(tr("common.cancel"), role: .cancel) { bulkTags = "" }
                Button(tr("native.actions.addTags")) {
                    let parsed = BulkTags.parse(bulkTags)
                    guard parsed.canAdd else { return }
                    bulkTags = ""
                    Task { await library.run(.addTags, tags: parsed.tags) }
                }
                .disabled(!BulkTags.parse(bulkTags).canAdd)
            } message: {
                Text(BulkTags.parse(bulkTags).error ?? tr("native.bulk.tagsHint"))
            }
            .sheet(isPresented: $pickingFolder) {
                FolderPickerView(mode: .bulk(count: library.selection?.count ?? 0), folders: services.folders) { folder in
                    Task { await library.run(.addToFolder, folder: folder) }
                }
            }
            .sheet(isPresented: $revisiting) {
                RevisitView(model: RevisitModel(backend: app.backend, library: library))
            }
            // The menu command asks the main library, never a folder's.
            // `initial`: the command can switch to Home first, so this view may start out already asked.
            .onChange(of: router.isRevisiting, initial: true) { _, asked in
                guard asked, library === services.home else { return }
                router.isRevisiting = false
                revisiting = true
            }
            .folderPrompt($folderPrompt, actions: FolderActions(folders: services.folders, library: library))
            .onChange(of: library.cards.isEmpty) { _, empty in if empty { library.checkHiddenCards() } }
            .onChange(of: library.pager.isLoading) { _, loading in
                if !loading, library.cards.isEmpty { library.checkHiddenCards() }
            }
            .sensoryFeedback(trigger: library.status) { _, status in
                guard let status else { return nil }
                return status.isError ? .error : .success
            }
            .onKeyPress(keys: [.upArrow, .downArrow, .leftArrow, .rightArrow]) { press in
                moveFocus(press.key)
            }
            .onKeyPress(.return) {
                guard let id = focusedCard, let card = library.cards.first(where: { $0.id == id }) else { return .ignored }
                open(card)
                return .handled
            }
            .onKeyPress(.escape) {
                guard library.isSelecting else { return .ignored }
                library.endSelection()
                return .handled
            }
    }

    private var searchPlacement: SearchFieldPlacement {
        #if os(iOS)
        .navigationBarDrawer(displayMode: .always)
        #else
        .automatic
        #endif
    }

    private var suggestions: [SearchToken] { SearchTokens.suggestions(for: library.text) }

    private var showsComposer: Bool {
        #if os(macOS)
        false
        #else
        // From the unfolded width, so folding iPhone Duo doesn't add the composer.
        CardGrid.columnCount(width: width) >= 3 && !library.isTrash
        #endif
    }

    /// iPhone Duo's hinge while it's partly open, when it runs down this view.
    /// Fully open or closed there's no active division, and the grid lays out as usual.
    private static func fold(in proxy: GeometryProxy) -> ClosedRange<Double>? {
        #if os(iOS)
        if #available(iOS 27.1, *) {
            guard let frame = proxy.reservedRegions(kind: .division).first?.frame,
                  frame.height > frame.width else { return nil }
            return frame.minX...frame.maxX
        }
        #endif
        return nil
    }

    private var folded: CardGrid.FoldedColumns? {
        fold.flatMap { CardGrid.foldedColumns(width: width, foldMinX: $0.lowerBound, foldMaxX: $0.upperBound) }
    }

    private var columns: Int { folded?.columns ?? CardGrid.columnCount(width: width) }
    private var columnWidth: Double {
        max(0, folded?.columnWidth ?? CardGrid.columnWidth(width: width, columns: columns))
    }

    @ViewBuilder private var content: some View {
        let cards = library.cards
        if cards.isEmpty, library.pager.error != nil {
            loadFailed
        } else if cards.isEmpty, !library.pager.isLoading {
            emptyState
        } else {
            // One scroll view for the skeleton and the grid, so the large title
            // keeps tracking it when the first page arrives.
            ScrollView {
                if library.query.revealsHiddenCards {
                    Label(HiddenTags.searchHint, systemImage: "eye.slash")
                        .font(.allo(.footnote))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, CardGrid.edge + 4)
                        .padding(.top, 4)
                }
                if library.pager.isStale {
                    refreshFailed
                }
                if cards.isEmpty {
                    SkeletonGrid(columns: columns, columnWidth: columnWidth)
                } else {
                    if library.showsPinnedRow, !library.pinned.isEmpty { pinnedRow }
                    grid(library.gridCards)
                    if library.pager.isLoadingMore {
                        ProgressView().padding(.bottom, 24)
                    } else if library.pager.error != nil, !library.pager.isStale {
                        loadMoreFailed
                    }
                }
            }
            .scrollDisabled(cards.isEmpty)
            .cardSwipeContainer()
            // Offline, a refresh would wait for the connection with the spinner showing.
            .refreshable { if app.isOnline { await library.refresh() } }
        }
    }

    private func grid(_ cards: [CardSummary]) -> some View {
        let nearEnd = Set(cards.suffix(5).map(\.id))
        let laidOut = layout(cards)
        let folded = folded
        return HStack(alignment: .top, spacing: CardGrid.gap) {
            ForEach(Array(laidOut.enumerated()), id: \.offset) { index, column in
                LazyVStack(spacing: CardGrid.gap) {
                    if index == 0, showsComposer {
                        InlineComposerTile(width: columnWidth)
                            .disabled(library.isSelecting)
                            .opacity(library.isSelecting ? 0.5 : 1)
                    }
                    ForEach(column) { card in
                        tile(card)
                            .onAppear { if nearEnd.contains(card.id) { library.pager.loadMore() } }
                    }
                }
                .frame(width: columnWidth)
                // The first column after the fold starts clear of it.
                .padding(.leading, index > 0 && index == folded?.leading ? (folded?.foldSpacing ?? 0) - CardGrid.gap : 0)
            }
        }
        .padding(.leading, folded?.leadingInset ?? CardGrid.edge)
        .padding(.trailing, folded == nil ? CardGrid.edge : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 8)
        .padding(.bottom, library.isSelecting ? 96 : 24)
    }

    /// The pinned cards above the grid, in pin order, scrolling sideways, as on the web.
    private var pinnedRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(tr("native.library.pinned"), systemImage: "pin")
                .font(.allo(.footnote).weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, CardGrid.edge + 4)
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: CardGrid.gap) {
                    ForEach(library.pinned) { card in tile(card, width: pinnedTileWidth) }
                }
                .padding(.horizontal, CardGrid.edge)
            }
            .scrollIndicators(.hidden)
        }
        .padding(.top, 8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(tr("native.library.pinned"))
    }

    /// A little narrower than a column, so the next pinned card shows at the edge.
    private var pinnedTileWidth: Double { (min(columnWidth, 220) * 0.85).rounded() }

    private func layout(_ cards: [CardSummary]) -> [[CardSummary]] {
        CardGrid.distribute(cards, columns: columns, reservedTopHeights: showsComposer ? [120] : []) {
            CardGrid.estimatedHeight($0, columnWidth: columnWidth)
        }
    }

    private func moveFocus(_ direction: KeyEquivalent) -> KeyPress.Result {
        let columns = layout(library.gridCards).filter { !$0.isEmpty }
        guard !columns.isEmpty else { return .ignored }
        guard let focused = focusedCard,
              let column = columns.firstIndex(where: { $0.contains { $0.id == focused } }),
              let row = columns[column].firstIndex(where: { $0.id == focused })
        else {
            focusedCard = columns[0].first?.id
            return .handled
        }
        var target: (Int, Int) = (column, row)
        switch direction {
        case .upArrow: target.1 = max(0, row - 1)
        case .downArrow: target.1 = min(columns[column].count - 1, row + 1)
        case .leftArrow: target.0 = max(0, column - 1)
        case .rightArrow: target.0 = min(columns.count - 1, column + 1)
        default: return .ignored
        }
        target.1 = min(target.1, columns[target.0].count - 1)
        focusedCard = columns[target.0][target.1].id
        return .handled
    }

    private func tile(_ card: CardSummary, width: Double? = nil) -> some View {
        let selected = library.selection.map { $0.contains(card.id) }
        return Button {
            #if os(macOS)
            if NSEvent.modifierFlags.contains(.command) { return library.toggleSelection(card.id) }
            #endif
            open(card)
        } label: {
            CardTile(card: card, width: width ?? columnWidth, isSelected: selected, isTrashed: library.isTrash)
        }
        .buttonStyle(.plain)
        .matchedTransitionSource(id: card.id, in: namespace)
        .focused($focusedCard, equals: card.id)
        .contextMenu { CardContextMenu(card: card, library: library, actions: menuActions) }
        .modifier(CardSwipeActions(card: card, library: library, actions: menuActions))
        #if os(macOS)
        // Mac only: on iOS a drag interaction beside the context menu kept the
        // app from settling for a minute after the menu opened.
        .draggable(card.url.flatMap(SafeURL.sanitize) ?? CardSheet.webURL(cardId: card.id, base: app.config.webURL))
        #endif
        .accessibilityAddTraits(selected == true ? .isSelected : [])
        .accessibilityIdentifier("card.\(card.id)")
    }

    private func open(_ card: CardSummary) {
        if library.isSelecting {
            library.toggleSelection(card.id)
        } else {
            router.open(CardRoute(id: card.id, summary: card))
        }
    }

    private var menuActions: CardMenuActions {
        CardMenuActions(
            open: open,
            edit: { editing = CardRoute(id: $0.id, summary: $0) },
            export: { card in
                Task {
                    let full = try? await app.backend.send(V1.card(card.id))
                    guard let full, case let .file(url, name, _) = CardSheet.shareTarget(full) else {
                        return library.show(tr("native.card.failed.download"), isError: true)
                    }
                    exporting = CardFile(fileName: name) { url }
                }
            },
            moveToTrash: { card in Task { await library.moveToTrash(card.id) } },
            confirmDeleteForever: { confirmingDeleteForever = $0 },
            moreLikeThis: { card in
                router.homePath.removeAll()
                router.foldersPath.removeAll()
                router.tab = .home
                AppServices.shared.home.moreLike(card.id, title: card.title)
            })
    }

    private var loadFailed: some View {
        ContentUnavailableView {
            Label(tr("native.library.loadFailed.title"), systemImage: "exclamationmark.triangle")
        } description: {
            Text(tr("native.errors.offline"))
        } actions: {
            Button(tr("common.retry")) { library.pager.retry() }.buttonStyle(.bordered)
        }
    }

    private var refreshFailed: some View {
        HStack {
            Label(tr("native.library.loadFailed.title"), systemImage: "exclamationmark.triangle")
                .font(.allo(.footnote))
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Button(tr("common.retry")) { library.pager.retry() }
                .font(.allo(.footnote).weight(.semibold))
                .buttonStyle(.borderless)
        }
        .padding(.horizontal, CardGrid.edge + 4)
        .padding(.top, 4)
    }

    private var loadMoreFailed: some View {
        VStack(spacing: 8) {
            Text(tr("native.library.loadMoreFailed")).font(.allo(.footnote)).foregroundStyle(.secondary)
            Button(tr("common.retry")) { library.pager.retry() }.buttonStyle(.bordered)
        }
        .padding(.bottom, 24)
    }

    @ViewBuilder private var emptyState: some View {
        let query = library.query
        if !query.isNarrowed {
            FirstCardView()
        } else {
            let state = query.emptyState()
            ContentUnavailableView {
                Label(state.title, systemImage: state.symbol)
            } description: {
                VStack(spacing: 8) {
                    if let message = semanticMessage ?? (state.message.isEmpty ? nil : state.message) { Text(message) }
                    if library.hasHiddenCards, !query.hasSearch { Text(HiddenTags.emptyViewHint) }
                }
            } actions: {
                if ["pending", "unavailable", "anchor_unavailable"].contains(library.semanticOutcome) {
                    Button(tr("common.tryAgain")) { library.reload() }.buttonStyle(.bordered)
                } else if !library.tokens.isEmpty || (library.filters.isActive && library.filters.folder == nil) {
                    Button(tr("native.library.clearFilters")) {
                        let folder = library.filters.folder
                        library.clearFilters()
                        library.filters.folder = folder
                    }
                    .buttonStyle(.bordered)
                } else if library.filters.folder != nil, library === services.home {
                    Button(tr("native.library.showAllCards")) { library.clearFilters() }.buttonStyle(.bordered)
                }
            }
        }
    }

    private var semanticMessage: String? {
        switch library.semanticOutcome {
        case "pending", "anchor_unavailable": tr("native.similar.pending")
        case "rate_limited": tr("native.similar.rateLimited")
        case "unavailable": tr("native.similar.unavailable")
        default: nil
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if library.isSelecting {
            ToolbarItem(placement: .confirmationAction) {
                Button(tr("common.done")) { library.endSelection() }
                    .accessibilityLabel(tr("native.library.doneSelecting"))
            }
            ToolbarItem {
                Button(tr("native.library.selectAll")) { library.selectAll() }
            }
        } else {
            #if os(macOS)
            ToolbarItem {
                Menu(tr("native.app.nav.add"), systemImage: "plus") {
                    Button(tr("native.capture.newNote"), systemImage: "square.and.pencil") { router.compose() }
                    Button(tr("native.capture.voiceMemo"), systemImage: "mic") { router.record() }
                    Button(tr("apple.library.uploadFiles"), systemImage: "arrow.up.doc") { router.isImportingFiles = true }
                }
                .accessibilityIdentifier("library.add")
            }
            #endif
            if library.isTrash {
                ToolbarItem {
                    Button(tr("native.trash.empty"), systemImage: "xmark.bin", role: .destructive) { confirmingEmptyTrash = true }
                        .disabled(!library.canEmptyTrash)
                        .accessibilityIdentifier("library.emptyTrash")
                }
            }
            ToolbarItem {
                LibraryMenu(library: library, revisit: { revisiting = true }, saveSmartFolder: saveSmartFolder,
                            emptyTrash: library.isTrash ? { confirmingEmptyTrash = true } : nil)
            }
        }
    }

    private var saveSmartFolder: (() -> Void)? {
        let query = library.query
        guard let smart = query.smartFolderQuery, query.filters.folder == nil else { return nil }
        return {
            folderPrompt = .smart(query: smart, name: query.suggestedSmartFolderName,
                                  dropsFilters: query.smartFolderDropsFilters)
        }
    }

    @ViewBuilder private var bottomOverlay: some View {
        VStack(spacing: 12) {
            if let status = library.status {
                StatusToast(status: status)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if library.isSelecting {
                SelectionBar(library: library, confirmDeleteForever: { confirmingBulkDelete = true },
                             addTags: { addingTags = true }, addToFolder: { pickingFolder = true })
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .padding(.bottom, 16)
        .animation(.smooth, value: library.status)
        .animation(.smooth, value: library.isSelecting)
    }
}

struct LibraryMenu: View {
    @Bindable var library: LibraryModel
    let revisit: () -> Void
    let saveSmartFolder: (() -> Void)?
    var emptyTrash: (() -> Void)?

    var body: some View {
        Menu {
            Section {
                Button(tr("native.actions.select"), systemImage: "checkmark.circle") { library.beginSelection() }
                    .accessibilityIdentifier("library.select")
                Button(tr("native.revisit.title"), systemImage: "rectangle.stack", action: revisit)
                    .disabled(library.isTrash || library.isArchive || library.cards.isEmpty)
                    .accessibilityIdentifier("library.revisit")
            }
            Section(tr("native.library.menu.show")) {
                Toggle(isOn: $library.filters.favoritesOnly) { Label(tr("native.filters.favorites"), systemImage: "heart") }
                Toggle(isOn: $library.filters.archivedOnly) { Label(tr("native.filters.archive"), systemImage: "archivebox") }
                Toggle(isOn: $library.filters.trashOnly) { Label(tr("native.filters.trash"), systemImage: "trash") }
                Menu {
                    ForEach(CardType.allCases) { type in
                        Toggle(type.plural, isOn: Binding(
                            get: { library.filters.types.contains(type) },
                            set: { _ in library.filters = library.filters.togglingType(type) }))
                    }
                } label: {
                    Label(tr("native.library.menu.type"), systemImage: "square.grid.2x2")
                }
                Menu {
                    ForEach(ColorHue.all) { hue in
                        Toggle(isOn: Binding(
                            get: { library.filters.hue == hue },
                            set: { library.filters.hue = $0 ? hue : nil })) {
                            Label {
                                Text(hue.label)
                            } icon: {
                                colorDot(Color(hex: hue.hex) ?? .gray)
                            }
                        }
                    }
                } label: {
                    Label(tr("native.library.menu.color"), systemImage: "paintpalette")
                }
            }
            Picker(tr("native.library.menu.sort"), selection: Binding(get: { sortKind }, set: { chooseSort($0) })) {
                ForEach(Array(LibrarySort.menu.enumerated()), id: \.offset) { index, sort in
                    Text(sort.label).tag(index)
                }
            }
            .pickerStyle(.inline)
            if library.sort.isShuffle {
                Section {
                    Button(tr("native.library.menu.reshuffle"), systemImage: "shuffle") { library.shuffle() }
                }
            }
            if let emptyTrash {
                Section {
                    Button(tr("native.trash.empty"), systemImage: "xmark.bin", role: .destructive, action: emptyTrash)
                        .disabled(!library.canEmptyTrash)
                }
            }
            if saveSmartFolder != nil || narrowed {
                Section {
                    if let saveSmartFolder {
                        Button(tr("native.library.menu.saveSmartFolder"), systemImage: "folder.badge.gearshape", action: saveSmartFolder)
                    }
                    if narrowed {
                        Button(tr("native.library.clearFilters"), systemImage: "xmark.circle", role: .destructive) {
                            library.filters = LibraryFilters(folder: library.filters.folder)
                        }
                    }
                }
            }
        } label: {
            Label(tr("common.more"), systemImage: narrowed || library.sort != .newest
                ? "ellipsis.circle.fill" : "ellipsis.circle")
                .labelStyle(.iconOnly)
        }
        .accessibilityLabel(tr("common.more"))
        .accessibilityIdentifier("library.more")
    }

    private var narrowed: Bool {
        var filters = library.filters
        filters.folder = nil
        return filters.isActive
    }

    private var sortKind: Int { LibrarySort.menu.firstIndex { $0.sameKind(as: library.sort) } ?? 0 }

    private func chooseSort(_ kind: Int) {
        let picked = LibrarySort.menu[kind]
        if picked.isShuffle {
            if !library.sort.isShuffle { library.shuffle() }
        } else {
            library.sort = picked
        }
    }
}

struct SelectionBar: View {
    let library: LibraryModel
    let confirmDeleteForever: () -> Void
    let addTags: () -> Void
    let addToFolder: () -> Void
    @Namespace private var glass

    var body: some View {
        let disabled = (library.selection?.isEmpty ?? true) || library.isRunningBulkAction
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                if library.isTrash {
                    Button(tr("native.actions.restore"), systemImage: "arrow.uturn.backward") { Task { await library.run(.restore) } }
                        .glassEffectID("restore", in: glass)
                    Button(tr("native.actions.deleteForever"), systemImage: "trash", role: .destructive, action: confirmDeleteForever)
                        .glassEffectID("forever", in: glass)
                } else {
                    if library.isArchive {
                        Button(tr("native.actions.unarchive"), systemImage: "tray.and.arrow.up") { Task { await library.run(.unarchive) } }
                            .glassEffectID("unarchive", in: glass)
                    } else {
                        Button(tr("native.actions.archive"), systemImage: "archivebox") { Task { await library.run(.archive) } }
                            .glassEffectID("archive", in: glass)
                    }
                    Button(tr("native.bulk.addTagsEllipsis"), systemImage: "tag", action: addTags)
                        .glassEffectID("tags", in: glass)
                    Button(tr("native.bulk.addToFolderEllipsis"), systemImage: "folder.badge.plus", action: addToFolder)
                        .glassEffectID("folder", in: glass)
                    let unfavorite = !library.selectedCards.isEmpty && library.selectedCards.allSatisfy(\.favorited)
                    Button(unfavorite ? tr("native.bulk.removeFromFavorites") : tr("native.bulk.addToFavorites"),
                           systemImage: unfavorite ? "heart.slash" : "heart") {
                        Task { await library.run(unfavorite ? .unfavorite : .favorite) }
                    }
                    .glassEffectID("favorite", in: glass)
                    Button(tr("native.actions.moveToTrash"), systemImage: "trash", role: .destructive) { Task { await library.run(.delete) } }
                        .glassEffectID("delete", in: glass)
                }
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.glass)
            .controlSize(.large)
            .disabled(disabled)
        }
    }
}

struct StatusToast: View {
    let status: LibraryModel.StatusMessage
    @Environment(\.openURL) private var openURL
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: status.isError ? "exclamationmark.circle" : "checkmark.circle")
                .foregroundStyle(status.isError ? .red : .green)
            Text(status.text).font(.allo(.subheadline).weight(.medium))
            if let undo = status.undo {
                Button(tr("common.undo")) { undo() }
                    .font(.allo(.subheadline).weight(.semibold))
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("status.undo")
            }
            #if os(macOS)
            if status.isCardLimit {
                Button(tr("native.app.upgrade")) { openURL(app.config.planURL) }
                    .buttonStyle(.borderless)
            }
            #endif
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: status.undo == nil ? .combine : .contain)
        .accessibilityAddTraits(.isStaticText)
        .onAppear { AccessibilityNotification.Announcement(status.text).post() }
    }
}

struct FirstCardView: View {
    @Environment(AppRouter.self) private var router

    var body: some View {
        VStack(spacing: 20) {
            Image("Wordmark")
                .resizable()
                .scaledToFit()
                .frame(width: 72)
                .foregroundStyle(.primary)
                .accessibilityLabel("Teak")
            VStack(spacing: 6) {
                Text(tr("native.library.firstCard.title")).font(.allo(.headline))
                Text(tr("native.library.firstCard.message"))
                    .font(.allo(.subheadline))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            Button(tr("native.library.firstCard.writeNote"), systemImage: "square.and.pencil") { router.compose() }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
        }
        .padding(.horizontal, 40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// A colored dot for menus. Menus draw SwiftUI symbols as monochrome
/// templates, so the dot is a platform image that keeps its color.
func colorDot(_ color: Color) -> Image {
    #if os(macOS)
    let configuration = NSImage.SymbolConfiguration(paletteColors: [NSColor(color)])
    if let image = NSImage(systemSymbolName: "circle.fill", accessibilityDescription: nil)?
        .withSymbolConfiguration(configuration) {
        image.isTemplate = false
        return Image(nsImage: image)
    }
    #else
    if let image = UIImage(systemName: "circle.fill")?.withTintColor(UIColor(color), renderingMode: .alwaysOriginal) {
        return Image(uiImage: image)
    }
    #endif
    return Image(systemName: "circle.fill")
}
