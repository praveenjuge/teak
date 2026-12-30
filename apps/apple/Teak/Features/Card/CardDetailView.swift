import SwiftUI
import TeakCore
import TeakUI

struct CardDetailView: View {
    let route: CardRoute
    let library: LibraryModel
    @Environment(AppModel.self) private var app
    // Leaves through the router and opens links directly: reading
    // `dismiss` or `openURL` here fed a render loop with the library's
    // NavigationStack on iOS 26, and the page never appeared.
    @Environment(AppRouter.self) private var router
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var model: CardDetailModel?
    @State private var showsInspector = true
    @State private var width = 0.0
    @State private var showEditSheet = false
    @State private var exporting: CardFile?
    #if os(iOS)
    @State private var photosAccessOff = false
    #endif
    @State private var confirmDeleteForever = false
    @State private var pickingFolders = false
    @State private var editingLink = false
    @State private var feedback = 0

    var body: some View {
        Group {
            if let model {
                content(model)
            } else {
                loading
            }
        }
        .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
        .modifier(CardTitle(title: title, editable: editsTitle) { [model] text in Task { await model?.saveTitle(text) } })
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        // Swiping back while the card is still zooming open leaves its bars on the library,
        // so the card gives them up itself once it's off the path.
        .toolbarVisibility(sizeClass == .compact && router.isOpen(route.id) ? .hidden : .automatic, for: .tabBar)
        #endif
        .task {
            if model == nil { model = CardDetailModel(id: route.id, backend: app.backend, spotlight: app.spotlight, reportsOpen: true) }
            model?.start()
        }
        .onDisappear { model?.stop() }
    }

    private var editsTitle: Bool {
        guard let card = model?.card else { return false }
        return card.type == .link && !card.deleted
    }

    private var title: String {
        if let card = model?.card {
            return card.type == .link ? CardSheet.linkTitle(card) : CardSheet.title(card, fallback: route.summary?.title)
        }
        switch route.summary?.type {
        case .text: return tr("native.card.note")
        case .quote: return tr("cards.types.quote")
        default: return route.summary?.title ?? tr("native.card.previewTitle")
        }
    }

    private var isWide: Bool {
        #if os(macOS)
        true
        #else
        sizeClass == .regular && width >= 700
        #endif
    }

    @ViewBuilder private func content(_ model: CardDetailModel) -> some View {
        if let card = model.card {
            page(card, model)
            .toolbar { if router.isOpen(route.id) { toolbar(card, model) } }
            .sheet(isPresented: $showEditSheet) { CardEditView(cardId: card.id) }
            .sheet(isPresented: $editingLink) {
                EditLinkSheet(address: card.url ?? "") { await model.saveLink($0) }
            }
            .sheet(isPresented: $pickingFolders) {
                FolderPickerView(mode: .card(id: card.id, folderIds: card.folderIds ?? []), folders: AppServices.shared.folders)
            }
            .overlay(alignment: .bottom) {
                if let notice = model.notice {
                    StatusToast(status: notice)
                        .padding(.bottom, 16)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.smooth, value: model.notice)
            .environment(\.openURL, OpenURLAction { url in
                guard let id = CardLinkURL.cardId(url) else {
                    return ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
                }
                router.open(CardRoute(id: id, summary: nil))
                return .handled
            })
            .focusedSceneValue(\.cardCommands, commands(card, model))
            .fileExporter(isPresented: Binding(presenting: $exporting), item: exporting,
                          contentTypes: exporting.map { [$0.contentType] } ?? [], defaultFilename: exporting?.fileName) { result in
                switch result {
                case .success: model.show(tr("native.capture.saved"))
                case .failure: model.show(tr("native.card.failed.download"), isError: true)
                }
                exporting = nil
            }
            #if os(iOS)
            .photosAccessAlert(isPresented: $photosAccessOff)
            #endif
            .confirmationDialog(tr("native.card.deleteForever.title"), isPresented: $confirmDeleteForever) {
                Button(tr("native.actions.deleteForever"), role: .destructive) { run { await model.deleteForever() } }
            } message: {
                Text(tr("native.card.deleteForever.message"))
            }
            .sensoryFeedback(.success, trigger: feedback)
        } else if model.isLoading {
            loading
        } else {
            ContentUnavailableView(tr("native.card.unavailable.title"), icon: "triangle-exclamation-point",
                                   description: Text(tr("native.card.unavailable.movedMessage")))
        }
    }

    @ViewBuilder private func page(_ card: Card, _ model: CardDetailModel) -> some View {
        if isWide {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    hero(card, model)
                    errorLabel(model)
                }
                .padding(20)
                .frame(maxWidth: 820)
                .frame(maxWidth: .infinity)
            }
            .scrollEdgeEffectStyle(.soft, for: .top)
            .inspector(isPresented: $showsInspector) {
                Form { sections(card, model) }
                    .formStyle(.grouped)
                    .inspectorColumnWidth(min: 260, ideal: 320, max: 420)
            }
        } else {
            Form {
                Section {
                    if card.type == .text {
                        hero(card, model)
                    } else {
                        hero(card, model)
                            .listRowInsets(EdgeInsets(top: 12, leading: 0, bottom: 12, trailing: 0))
                            .listRowBackground(Color.clear)
                    }
                    errorLabel(model)
                }
                sections(card, model)
            }
            .formStyle(.grouped)
            .contentMargins(.top, 8, for: .scrollContent)
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
        }
    }

    @ViewBuilder private func errorLabel(_ model: CardDetailModel) -> some View {
        if let message = model.message {
            Label(message, icon: "circle-exclamation-point").foregroundStyle(.red)
        }
    }

    /// On iPhone an image card opens with its tile's picture, where the card will show it.
    @ViewBuilder private var loading: some View {
        if sizeClass == .compact, let tile = route.summary, tile.type == .image,
           let url = SafeURL.sanitize(CardGrid.tileImageURL(tile)), let ratio = tile.aspectRatio, ratio > 0 {
            ScrollView {
                RemoteImage(url, contentMode: .fit)
                    .aspectRatio(ratio, contentMode: .fit)
                    .clipShape(.rect(cornerRadius: 16))
                    .frame(maxWidth: .infinity, maxHeight: ImagePreview.maxHeight)
                    .padding(20)
            }
            .scrollEdgeEffectStyle(.soft, for: .top)
            .accessibilityLabel(tile.title)
        } else {
            ProgressView()
        }
    }

    private func sections(_ card: Card, _ model: CardDetailModel) -> some View {
        CardSections(card: model.displayedCard ?? card, backlinks: model.backlinks?.backlinks ?? [],
                     hasMoreBacklinks: model.backlinks?.hasMore == true,
                     folderNames: folderNames(card), openCard: { router.open(CardRoute(id: $0, summary: nil)) },
                     openSource: open, editFolders: card.deleted ? nil : { pickingFolders = true },
                     suggestedTags: card.deleted ? nil : SuggestedTagActions(
                         keep: { tag in Task { await model.keepTag(tag) } },
                         remove: { tag in Task { await model.removeSuggestedTag(tag) } }))
    }

    private func folderNames(_ card: Card) -> [String] {
        let folders = AppServices.shared.folders
        return (card.folderIds ?? []).compactMap { folders.folder($0)?.name }
    }

    private func commands(_ card: Card, _ model: CardDetailModel) -> CardCommands? {
        guard !card.deleted else { return nil }
        return CardCommands(
            archived: card.archived,
            done: card.type == .link ? (LinkDone.verb(card.linkCategoryName), model.isDone) : nil,
            toggleArchive: { toggleArchive(card, model) },
            toggleDone: { Task { if await model.toggleDone() { feedback += 1 } } },
            moreLikeThis: { moreLikeThis(card) },
            refresh: { Task { await model.refreshDetails() } })
    }

    private func toggleArchive(_ card: Card, _ model: CardDetailModel) {
        let archived = !card.archived
        let action: BulkCardAction = archived ? .archive : .unarchive
        run {
            guard await model.setArchived(archived) else { return false }
            library.show(action.done(1)) {
                Task {
                    library.dismissStatus()
                    do { try await library.updateArchive(card.id, !archived) } catch { library.show(error) }
                }
            }
            return true
        }
    }

    private func moreLikeThis(_ card: Card) {
        router.homePath.removeAll()
        router.foldersPath.removeAll()
        router.tab = .home
        AppServices.shared.home.moreLike(card.id, title: CardSheet.title(card, fallback: route.summary?.title))
    }

    @ViewBuilder private func hero(_ card: Card, _ model: CardDetailModel) -> some View {
        CardPreview(card: model.displayedCard ?? card, linkTargets: model.linkTargets,
                    toggleTask: card.deleted ? nil : { item in Task { await model.toggleTask(item) } },
                    palette: card.deleted ? nil : PaletteActions(add: { await model.addColor($0) },
                                                                 remove: { await model.removeColor($0) }))
            #if os(macOS)
            .onTapGesture(count: 2) { if CardEdit.canEditContent(card.type) { showEditSheet = true } }
            #endif
    }

    /// iPhone keeps a card's actions in reach at the bottom, as Photos and Mail do, and the title bar for the title.
    private var actionPlacement: ToolbarItemPlacement {
        #if os(iOS)
        sizeClass == .compact ? .bottomBar : .automatic
        #else
        .automatic
        #endif
    }

    @ToolbarContentBuilder
    private func toolbar(_ card: Card, _ model: CardDetailModel) -> some ToolbarContent {
        if card.deleted {
            ToolbarItem(placement: actionPlacement) {
                Button(tr("native.actions.restore"), icon: "rotate-ccw") { run { await model.restore() } }
            }
            ToolbarSpacer(sizeClass == .compact ? .flexible : .fixed, placement: actionPlacement)
            ToolbarItem(placement: actionPlacement) {
                Button(tr("native.actions.deleteForever"), icon: "trash", role: .destructive) { confirmDeleteForever = true }
                    .tint(.red)
            }
        } else {
            ToolbarItem(placement: actionPlacement) { shareButton(card) }
            ToolbarSpacer(sizeClass == .compact ? .flexible : .fixed, placement: actionPlacement)
            ToolbarItemGroup(placement: actionPlacement) {
                Button(model.isFavorited ? tr("native.actions.unfavorite") : tr("native.actions.favorite"),
                       icon: model.isFavorited ? "heart-solid" : "heart") {
                    Task { if await model.toggleFavorite() { feedback += 1 } }
                }
                #if os(macOS)
                .foregroundStyle(model.isFavorited ? .red : .primary) // Mac toolbars ignore a tint.
                #else
                .tint(model.isFavorited ? .red : nil)
                #endif
                .symbolEffect(.bounce, value: model.isFavorited)
                if card.type == .link {
                    Button(model.isDone ? LinkDone.doneLabel(card.linkCategoryName) : LinkDone.markLabel(card.linkCategoryName),
                           icon: model.isDone ? "circle-check-solid" : "circle") {
                        Task { if await model.toggleDone() { feedback += 1 } }
                    }
                    .tint(model.isDone ? .green : nil)
                    .contentTransition(.symbolEffect(.replace))
                    .accessibilityAddTraits(model.isDone ? .isSelected : [])
                    .accessibilityIdentifier("detail.done")
                }
                Button(tr("common.edit"), icon: "pencil") { showEditSheet = true }
                    .keyboardShortcut("e", modifiers: .command)
            }
            ToolbarSpacer(sizeClass == .compact ? .flexible : .fixed, placement: actionPlacement)
            ToolbarItem(placement: actionPlacement) {
                Menu(tr("common.more"), icon: "ellipsis") { moreMenu(card, model) }
                    .accessibilityIdentifier("detail.more")
            }
            if isWide {
                ToolbarItem {
                    Button(tr("native.card.sections.info"), icon: "panel-right") { showsInspector.toggle() }
                        .keyboardShortcut("i", modifiers: [.command, .option])
                }
            }
        }
    }

    @ViewBuilder private func moreMenu(_ card: Card, _ model: CardDetailModel) -> some View {
        Section {
            if let copy = CardSheet.copyText(card) {
                Button(CardSheet.copyLabel(card), icon: "copy") {
                    Pasteboard.copy(copy)
                    model.show(tr("native.card.copied"))
                }
            }
            if card.type == .link {
                if let url = SafeURL.sanitize(card.url) {
                    Button(tr("native.actions.openLink"), icon: "compass") { open(url) }
                } else if card.url != nil {
                    Button(tr("native.actions.openLink"), icon: "compass") { model.message = tr("native.card.unsafeLink") }
                }
                Button(tr("native.card.editLink.menu"), icon: "square-pen") { editingLink = true }
                    .accessibilityIdentifier("detail.editLink")
            }
            #if os(iOS)
            if card.fileUrl != nil, CardSheet.photosMedia(card.type, fileName: card.fileMetadata?.fileName,
                                                          mimeType: card.fileMetadata?.mimeType) != nil {
                Button(tr("apple.photos.save"), icon: "image-down") {
                    Task { photosAccessOff = !(await CardFiles.saveToPhotos(card) { model.show($0, isError: $1) }) }
                }
            }
            #endif
            if case let .file(url, name, _) = CardSheet.shareTarget(card) {
                Button(downloadLabel, icon: "circle-arrow-down") {
                    exporting = CardFile(fileName: name) { url }
                }
            }
        }
        Section {
            Button(card.archived ? tr("native.actions.unarchive") : tr("native.actions.archive"),
                   icon: card.archived ? "archive-arrow-up" : "archive") {
                toggleArchive(card, model)
            }
            Button(tr("native.card.folders"), icon: "folder") { pickingFolders = true }
            Button(tr("native.actions.moreLikeThis"), icon: "sparkles") { moreLikeThis(card) }
            Button(tr("native.actions.refreshDetails"), icon: "refresh-cw") { Task { await model.refreshDetails() } }
                .disabled(model.isRefreshing)
        }
        Section {
            Button(tr("native.actions.copyLinkToCard"), icon: "link") {
                Pasteboard.copy(webURL(card).absoluteString)
                model.show(tr("native.actions.linkCopied"))
            }
            Button(tr("native.actions.openOnWeb"), icon: "globe") { open(webURL(card)) }
        }
        Button(tr("native.actions.moveToTrash"), icon: "trash", role: .destructive) { moveToTrash(card, model) }
    }

    private func moveToTrash(_ card: Card, _ model: CardDetailModel) {
        run {
            guard await model.moveToTrash() else { return false }
            library.showTrashed(card.id)
            return true
        }
    }

    private var downloadLabel: String {
        #if os(macOS)
        tr("native.actions.download")
        #else
        tr("native.actions.saveToFiles")
        #endif
    }

    @ViewBuilder private func shareButton(_ card: Card) -> some View {
        switch CardSheet.shareTarget(card) {
        case let .text(text, subject):
            if let url = SafeURL.sanitize(text), card.type == .link {
                ShareLink(item: url, subject: subject.map(Text.init)) { Label(tr("native.actions.share"), icon: "share") }
            } else {
                ShareLink(item: text) { Label(tr("native.actions.share"), icon: "share") }
            }
        case let .file(url, name, _):
            ShareLink(item: CardFile(fileName: name) { url }, preview: SharePreview(name)) {
                Label(tr("native.actions.share"), icon: "share")
            }
        case .none:
            Button(tr("native.actions.share"), icon: "share") {}.disabled(true)
        }
    }

    private func open(_ url: URL) {
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
    }

    private func webURL(_ card: Card) -> URL { CardSheet.webURL(cardId: card.id, base: app.config.webURL) }

    private func run(_ action: @escaping () async -> Bool) {
        Task {
            if await action() {
                feedback += 1
                router.close(route.id)
            }
        }
    }
}

private struct CardTitle: ViewModifier {
    let title: String
    let editable: Bool
    let save: (String) -> Void
    @State private var draft = ""
    @State private var sent: String?

    func body(content: Content) -> some View {
        if editable {
            content
                .navigationTitle($draft)
                .toolbarTitleMenu { RenameButton() }
                .onAppear { draft = title }
                .onChange(of: title) { old, saved in
                    if draft == old || draft == sent { draft = saved }
                    if sent == saved { sent = nil }
                }
                .task(id: draft) {
                    let typed = draft
                    guard typed != title else { return }
                    try? await Task.sleep(for: .milliseconds(400))
                    guard !Task.isCancelled else { return }
                    if typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        draft = title
                    } else {
                        flush(typed)
                    }
                }
                .onDisappear { flush(draft) }
        } else {
            content.navigationTitle(title)
        }
    }

    private func flush(_ typed: String) {
        guard typed != title, typed != sent, !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        sent = typed
        save(typed)
    }
}

private struct EditLinkSheet: View {
    let address: String
    let save: (String) async -> String?
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var error: String?
    @State private var isSaving = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(tr("native.card.editLink.label"), text: $text)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                        .onSubmit(submit)
                        .accessibilityIdentifier("editLink.field")
                } footer: {
                    Group {
                        if let error {
                            Text(error).foregroundStyle(.red)
                        } else {
                            Text(tr("native.card.editLink.message"))
                        }
                    }
                    .font(.allo(.footnote))
                }
            }
            .formStyle(.grouped)
            .navigationTitle(tr("native.card.editLink.title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(tr("common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("common.save"), action: submit)
                        .disabled(isSaving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 200)
        #else
        .presentationDetents([.medium])
        #endif
        .onAppear { text = address }
    }

    private func submit() {
        guard !isSaving else { return }
        isSaving = true
        Task {
            defer { isSaving = false }
            if let message = await save(text) {
                error = message
            } else {
                dismiss()
            }
        }
    }
}
