import SwiftUI
import TeakCore
import TeakUI

enum FolderPrompt: Identifiable, Equatable {
    case create
    case rename(Folder)
    case smart(query: String, name: String, dropsFilters: Bool)
    case editSearch(Folder)

    var id: String {
        switch self {
        case .create: "create"
        case let .rename(folder): "rename-\(folder.id)"
        case let .smart(query, _, _): "smart-\(query)"
        case let .editSearch(folder): "search-\(folder.id)"
        }
    }

    var title: String {
        switch self {
        case .create: tr("native.folders.newFolder")
        case .rename: tr("native.folders.renameFolder")
        case .smart: tr("native.folders.saveAsSmartFolder")
        case .editSearch: tr("native.folders.editSmartFolder")
        }
    }

    var message: String {
        switch self {
        case .create: tr("native.folders.createMessage")
        case .rename: tr("native.folders.renameMessage")
        case let .smart(_, _, dropsFilters):
            dropsFilters ? tr("native.folders.smartMessageDropsFilters") : tr("native.folders.smartMessage")
        case .editSearch: tr("native.folders.smartMessage")
        }
    }

    var confirm: String {
        switch self {
        case .create: tr("native.folders.createFolder")
        case .rename, .editSearch: tr("common.save")
        case .smart: tr("native.folders.saveSmartFolder")
        }
    }

    var initialName: String {
        switch self {
        case .create: ""
        case let .rename(folder), let .editSearch(folder): folder.name
        case let .smart(_, name, _): name
        }
    }

    var initialQuery: String? {
        if case let .editSearch(folder) = self { return folder.query ?? "" }
        return nil
    }
}

@MainActor
struct FolderActions {
    let folders: FoldersModel
    let library: LibraryModel

    func submit(_ prompt: FolderPrompt, name: String, query: String = "", open: Bool = true) async {
        do {
            switch prompt {
            case .create:
                _ = try await folders.create(name: name)
            case let .rename(folder):
                try await folders.rename(folder, to: name)
                if library.filters.folder?.id == folder.id { library.filters.folder?.name = name }
            case let .editSearch(folder):
                let saved = try await folders.update(folder, name: name, query: query)
                if library.filters.folder?.id == folder.id { library.filters.folder = FolderScope(saved) }
                library.show(tr("native.folders.savedName", saved.name))
            case let .smart(query, _, _):
                let saved = try await folders.create(name: name, smartQuery: query)
                library.show(tr("native.folders.savedName", saved.name))
                if open { library.open(saved) }
            }
        } catch {
            library.show(error.teakMessage, isError: true)
        }
    }

    func delete(_ folder: Folder) async {
        do {
            try await folders.delete(folder)
            if library.filters.folder?.id == folder.id { library.open(nil) }
            library.show(tr("native.folders.deletedName", folder.name)) {
                Task {
                    library.dismissStatus()
                    do { try await folders.restore(folder) } catch {
                        library.show(tr("native.folders.restoreFailed"), isError: true)
                    }
                }
            }
        } catch {
            library.show(tr("native.folders.deleteFailed"), isError: true)
        }
    }
}

struct FolderPromptModifier: ViewModifier {
    @Binding var prompt: FolderPrompt?
    let actions: FolderActions
    @State private var name = ""
    @State private var query = ""

    func body(content: Content) -> some View {
        content
            .alert(prompt?.title ?? "", isPresented: Binding(presenting: $prompt), presenting: prompt) { prompt in
                TextField(tr("native.folders.folderName"), text: $name)
                    .accessibilityIdentifier("folder.name")
                if prompt.initialQuery != nil {
                    TextField(tr("native.folders.search"), text: $query)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .accessibilityIdentifier("folder.query")
                }
                Button(tr("common.cancel"), role: .cancel) { self.prompt = nil }
                Button(prompt.confirm) {
                    let submitted = (name, query)
                    Task { await actions.submit(prompt, name: submitted.0, query: submitted.1) }
                }
                .disabled(isBlank(name) || (prompt.initialQuery != nil && isBlank(query)))
            } message: { prompt in
                Text(prompt.message)
            }
            .onChange(of: prompt) { _, next in
                name = next?.initialName ?? ""
                query = next?.initialQuery ?? ""
            }
    }

    private func isBlank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

extension View {
    func folderPrompt(_ prompt: Binding<FolderPrompt?>, actions: FolderActions) -> some View {
        modifier(FolderPromptModifier(prompt: prompt, actions: actions))
    }
}

extension Folder {
    /// The colour picked for the folder, in the system's own shade of it.
    var tint: Color {
        switch color {
        case "gray": .gray
        case "red": .red
        case "orange": .orange
        case "amber": .yellow
        case "green": .green
        case "teal": .teal
        case "blue": .blue
        case "violet": .purple
        case "pink": .pink
        default: .secondary
        }
    }
}

struct FolderLabel: View {
    let folder: Folder
    /// A sidebar tints the icon itself, so the selected row's can turn white.
    var inSidebar = false

    var body: some View {
        Label {
            Text(folder.name).lineLimit(1)
        } icon: {
            if inSidebar {
                Image(icon: folder.symbol)
            } else {
                Image(icon: folder.symbol).foregroundStyle(folder.tint)
            }
        }
        .badge(folder.isSmart ? nil : Text(Int(folder.activeCardCount), format: .number.locale(AppLanguage.locale)))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(folder.isSmart ? tr("native.folders.smartLabel", folder.name) : folder.name)
    }
}

struct FolderMenu: View {
    let folder: Folder
    @Binding var prompt: FolderPrompt?
    let actions: FolderActions

    var body: some View {
        FolderEditButton(folder: folder, prompt: $prompt)
        Button(tr("common.delete"), icon: "trash", role: .destructive) { Task { await actions.delete(folder) } }
    }
}

struct FolderEditButton: View {
    let folder: Folder
    @Binding var prompt: FolderPrompt?

    var body: some View {
        if folder.isSmart {
            Button(tr("native.folders.editSearchMenu"), icon: "search") { prompt = .editSearch(folder) }
        } else {
            Button(tr("native.folders.renameMenu"), icon: "pencil") { prompt = .rename(folder) }
        }
    }
}

#if os(iOS)
struct FoldersTab: View {
    let namespace: Namespace.ID
    @Environment(AppRouter.self) private var router

    private var services: AppServices { AppServices.shared }

    var body: some View {
        @Bindable var router = router
        let library = services.folderLibrary
        NavigationStack(path: $router.foldersPath) {
            FoldersPage(library: library, folders: services.folders)
                .navigationDestination(for: FoldersRoute.self) { route in
                    switch route {
                    case .folder:
                        LibraryView(library: library, namespace: namespace)
                    case let .card(card):
                        CardDetailView(route: card, library: library)
                            .navigationTransition(.zoom(sourceID: card.id, in: namespace))
                    }
                }
        }
        .environment(\.filterLibrary, LibraryFilterAction(
            tag: { tag in show { services.home.filterByTag(tag) } },
            type: { type in show { services.home.filterByType(type) } }))
    }

    private func show(_ change: () -> Void) {
        services.home.open(nil)
        change()
        router.foldersPath = []
        router.homePath = []
        router.tab = .home
    }
}

struct FoldersPage: View {
    let library: LibraryModel
    let folders: FoldersModel
    @Environment(AppRouter.self) private var router
    @State private var prompt: FolderPrompt?

    private var actions: FolderActions { FolderActions(folders: folders, library: library) }

    var body: some View {
        List {
            ForEach(folders.folders) { folder in
                Button {
                    library.open(folder)
                    router.foldersPath = [.folder(folder.id)]
                } label: {
                    FolderLabel(folder: folder).contentShape(.rect)
                }
                .accessibilityIdentifier("folder.\(folder.id)")
                .contextMenu { FolderMenu(folder: folder, prompt: $prompt, actions: actions) }
                .swipeActions {
                    Button(tr("common.delete"), icon: "trash", role: .destructive) {
                        Task { await actions.delete(folder) }
                    }
                    FolderEditButton(folder: folder, prompt: $prompt)
                }
            }
        }
        .tint(.primary)
        .onChange(of: folders.folders.prefix(4).map(\.id), initial: true) {
            library.prepare(Array(folders.folders.prefix(4)))
        }
        .overlay {
            if !folders.isLoaded {
                ProgressView()
            } else if folders.folders.isEmpty {
                ContentUnavailableView {
                    Label(tr("native.folders.emptyTitle"), image: "folder")
                } description: {
                    Text(tr("native.folders.emptyMessage"))
                } actions: {
                    Button(tr("native.folders.newFolder")) { prompt = .create }.buttonStyle(.bordered)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if let status = library.status {
                StatusToast(status: status)
                    .padding(.bottom, 16)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.smooth, value: library.status)
        .navigationTitle(tr("native.folders.title"))
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(tr("native.folders.newFolder"), icon: "folder-plus") { prompt = .create }
                    .accessibilityIdentifier("folders.new")
            }
        }
        .folderPrompt($prompt, actions: actions)
    }
}
#endif

struct FolderPickerView: View {
    enum Mode {
        case card(id: String, folderIds: [String])
        case bulk(count: Int)
    }

    let mode: Mode
    let folders: FoldersModel
    var onPick: (Folder) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var checked: [String] = []
    @State private var saved: [String] = []
    @State private var isSaving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Label(error, icon: "circle-exclamation-point").foregroundStyle(.red)
                }
                let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty, !folders.folders.contains(where: { $0.name.caseInsensitiveCompare(trimmed) == .orderedSame }) {
                    Button(tr("native.folders.createNamed", trimmed), icon: "folder-plus") {
                        Task { await create(trimmed) }
                    }
                }
                ForEach(visible) { folder in
                    Button { Task { await toggle(folder) } } label: {
                        HStack {
                            FolderLabel(folder: folder)
                            if case .card = mode {
                                Image(icon: checked.contains(folder.id) ? "circle-check-solid" : "circle")
                                    .foregroundStyle(checked.contains(folder.id) ? Color.accentColor : .secondary)
                            }
                        }
                    }
                    .accessibilityAddTraits(checked.contains(folder.id) ? .isSelected : [])
                }
                if visible.isEmpty, trimmed.isEmpty, folders.isLoaded {
                    Text(tr("native.folders.pickerEmpty")).foregroundStyle(.secondary)
                }
            }
            .tint(.primary)
            .searchable(text: $query, prompt: tr("native.folders.findOrCreate"))
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(tr("common.done")) { dismiss() } }
            }
        }
        .frame(minWidth: 360, minHeight: 420)
        .onAppear {
            if case let .card(_, ids) = mode {
                checked = ids
                saved = ids
            }
        }
    }

    private var title: String {
        switch mode {
        case .card: tr("native.folders.title")
        case let .bulk(count): tr("native.folders.addCardsTitle", count: count)
        }
    }

    private var visible: [Folder] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let manual = folders.manual
        return trimmed.isEmpty ? manual : manual.filter { $0.name.localizedCaseInsensitiveContains(trimmed) }
    }

    private func create(_ name: String) async {
        do {
            let folder = try await folders.create(name: name)
            query = ""
            await toggle(folder)
        } catch {
            self.error = error.teakMessage
        }
    }

    private func toggle(_ folder: Folder) async {
        switch mode {
        case let .card(id, _):
            if let index = checked.firstIndex(of: folder.id) { checked.remove(at: index) } else { checked.append(folder.id) }
            guard !isSaving else { return }
            isSaving = true
            defer { isSaving = false }
            while checked != saved {
                let next = checked
                do {
                    try await folders.setFolders(cardId: id, folderIds: next)
                    saved = next
                    error = nil
                } catch {
                    checked = saved
                    self.error = error.teakMessage
                }
            }
        case .bulk:
            onPick(folder)
            dismiss()
        }
    }
}
