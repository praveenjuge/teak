import CoreSpotlight
import PhotosUI
import SwiftUI
import TeakCore
import TeakUI

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(AppRouter.self) private var router
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openWindow) private var openWindow
    #if os(macOS)
    @Environment(\.openSettings) private var openSettings
    #endif

    private var isSignedIn: Bool { app.phase == .signedIn }

    #if os(iOS)
    init() {
        Allo.styleSystemBars()
    }
    #endif

    var body: some View {
        Group {
            switch app.phase {
            case .updateRequired: UpdateRequiredView()
            case .loading: LoadingView()
            case .offline: OfflineView(retry: app.retryConnection)
            case let .failed(message): FailedView(message: message, retry: app.retryConfiguration)
            case .signedOut: WelcomeView()
            case .signedIn: MainView()
            }
        }
        .animation(.smooth, value: app.phase)
        #if os(macOS)
        .frame(minWidth: isSignedIn ? 760 : 420, maxWidth: isSignedIn ? .infinity : 420,
               minHeight: isSignedIn ? 520 : 560, maxHeight: isSignedIn ? .infinity : 560)
        .onChange(of: isSignedIn) { _, signedIn in
            if signedIn { MainWindow.growToLibrarySize() }
        }
        #endif
        .task {
            app.start()
            AppServices.shared.openMainWindow = { openWindow(id: "main") }
            #if os(macOS)
            AppServices.shared.openSettingsWindow = { openSettings() }
            AppServices.shared.openVoiceMemoWindow = { openWindow(id: VoiceMemoView.windowID) }
            #endif
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { app.becameActive() }
        }
        .onChange(of: app.phase, initial: true) { _, phase in router.follow(phase) }
        #if os(iOS)
        // The Mac's app delegate takes links, so they open a closed window too.
        .onOpenURL { router.handle($0, phase: app.phase) }
        #endif
        .onContinueUserActivity(CSSearchableItemActionType) { activity in
            guard let id = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String,
                  TeakLink.isCardId(id) else { return }
            router.handle(TeakLink.card(id).url, phase: app.phase)
        }
        .sheet(item: Bindable(router).saveRequest) { request in
            SaveRequestView(text: request.text)
        }
    }
}

struct MainView: View {
    @Environment(AppModel.self) private var app
    @Environment(AppRouter.self) private var router
    @Environment(CaptureModel.self) private var capture
    @Namespace private var namespace
    @State private var photos: [PhotosPickerItem] = []
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    #endif

    #if os(iOS)
    private var addRole: TabRole? {
        if #available(iOS 27, *) { .prominent } else { nil }
    }
    #endif

    @ViewBuilder private var content: some View {
        #if os(macOS)
        SidebarMainView(namespace: namespace)
        #else
        if sizeClass == .regular {
            SidebarMainView(namespace: namespace)
        } else {
            tabs
        }
        #endif
    }

    #if os(iOS)
    @ViewBuilder private var tabs: some View {
        @Bindable var router = router
        let services = AppServices.shared
        TabView(selection: $router.tab) {
            // The selected tab shows its icon's solid twin, at the small icons' size.
            Tab(value: AppTab.home) {
                LibraryTab(library: services.home, path: $router.homePath, namespace: namespace)
            } label: { tabLabel(tr("native.filters.home"), "house", .home) }
            Tab(value: AppTab.folders) {
                FoldersTab(namespace: namespace)
            } label: { tabLabel(tr("native.folders.title"), "folder", .folders) }
            Tab(value: AppTab.add, role: addRole) {
                NavigationStack { AddView() }
            } label: { tabLabel(tr("native.app.nav.add"), "circle-plus", .add) }
            Tab(value: AppTab.settings) {
                NavigationStack { SettingsView() }
            } label: { tabLabel(tr("native.settings.title"), "settings", .settings) }
        }
        .tabViewStyle(.sidebarAdaptable)
    }

    private func tabLabel(_ title: String, _ icon: String, _ tab: AppTab) -> Label<Text, Image> {
        Label(title, icon: router.tab == tab ? "\(icon)-solid" : icon)
    }
    #endif

    var body: some View {
        @Bindable var router = router
        content
        #if os(iOS)
        .tabBarMinimizeBehavior(.onScrollDown)
        #endif
        .task { AppServices.shared.folders.start() }
        .task { await AppServices.shared.language.watch(AppServices.shared.app.backend) }
        #if os(iOS)
        .sheet(isPresented: $router.isComposing) { NoteComposerView() }
        .sheet(isPresented: $router.isRecording) { VoiceMemoView() }
        #endif
        .photosPicker(isPresented: $router.isPickingPhotos, selection: $photos,
                      maxSelectionCount: TeakLimits.maxFilesPerUpload, selectionBehavior: .ordered,
                      matching: .any(of: [.images, .videos]))
        .onChange(of: photos) { _, selection in
            guard !selection.isEmpty else { return }
            Task {
                await capture.uploadPhotos(selection)
                photos = []
            }
        }
        .fileImporter(isPresented: $router.isImportingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case let .success(urls) = result { Task { await capture.uploadPicked(urls) } }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $router.isUsingCamera) {
            CameraPicker { url in Task { await capture.upload([await CaptureModel.describe(url)]) } }
                .ignoresSafeArea()
        }
        #endif
        .captureAlert(when: !router.isComposing && !router.isRecording)
        .sensoryFeedback(.success, trigger: capture.savedCount)
        .overlay(alignment: .top) {
            VStack(spacing: 8) {
                if !app.isOnline {
                    banner(tr("native.app.offline.title"), image: "wifi-off")
                }
                if let upload = capture.upload {
                    banner(tr("native.app.uploadProgress", localizedNumber(min(upload.done + 1, upload.total)), localizedNumber(upload.total)),
                           image: "circle-arrow-up")
                }
            }
            .padding(.top, 8)
        }
        .animation(.smooth, value: capture.upload?.done)
        .animation(.smooth, value: app.isOnline)
    }

    private func banner(_ title: String, image: String) -> some View {
        Label(title, icon: image)
            .font(.allo(.subheadline).weight(.medium))
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .glassEffect(.regular, in: .capsule)
            .transition(.move(edge: .top).combined(with: .opacity))
    }
}

struct LibraryTab: View {
    let library: LibraryModel
    @Binding var path: [CardRoute]
    let namespace: Namespace.ID
    @Environment(CaptureModel.self) private var capture
    @Environment(AppRouter.self) private var router
    @State private var isDropTargeted = false

    var body: some View {
        NavigationStack(path: $path) {
            LibraryView(library: library, namespace: namespace)
                .navigationDestination(for: CardRoute.self) { route in
                    CardDetailView(route: route, library: library)
                        .id(route.id)
                        #if os(iOS)
                        .navigationTransition(.zoom(sourceID: route.id, in: namespace))
                        #endif
                }
        }
        .environment(\.filterLibrary, LibraryFilterAction(
            tag: { tag in
                path.removeAll()
                library.filterByTag(tag)
            },
            type: { type in
                path.removeAll()
                library.filterByType(type)
            }))
        .onDrop(of: [.fileURL, .image, .movie, .audio, .pdf, .url, .plainText, .data], isTargeted: $isDropTargeted) { providers in
            Task { await capture.save(providers) }
            return true
        }
        .overlay {
            if isDropTargeted {
                ZStack {
                    Rectangle().fill(.tint.opacity(0.08))
                    Label(tr("native.app.dropFiles"), icon: "file-down")
                        .font(.allo(.title3).weight(.semibold))
                        .padding(.horizontal, 20)
                        .padding(.vertical, 14)
                        .glassEffect(.regular, in: .capsule)
                }
                .ignoresSafeArea()
                .allowsHitTesting(false)
            }
        }
        #if os(macOS)
        .onPasteCommand(of: [.fileURL, .image, .url, .plainText]) { providers in
            Task { await capture.save(providers) }
        }
        #endif
    }
}

struct SaveRequestView: View {
    let text: String
    @Environment(AppModel.self) private var app
    @Environment(CaptureModel.self) private var capture
    @Environment(\.dismiss) private var dismiss
    @State private var status: Status = .saving
    @State private var started = false

    enum Status { case saving, saved, empty, signedOut, updateRequired, failed }

    var body: some View {
        VStack(spacing: 20) {
            switch status {
            case .saving: state(tr("native.app.saveRequest.savingTitle"), tr("native.app.saveRequest.savingMessage"), "circle-arrow-down")
            case .saved: state(tr("native.capture.saved"), tr("native.share.savedMessage"), "circle-check-solid")
            case .empty: state(tr("native.share.nothingToSave"), tr("native.app.saveRequest.emptyMessage"), "inbox")
            case .signedOut: state(tr("native.share.signInRequired"), tr("native.app.saveRequest.signedOutMessage"),
                                   "person.crop.circle.badge.exclamationmark")
            case .updateRequired: state(tr("native.app.updateRequired.title"), tr("native.app.updateRequired.message"),
                                        "download")
            case .failed: state(tr("native.app.saveRequest.failedTitle"), tr("native.errors.offline"), "circle-x")
            }
            if status != .saving && status != .saved {
                Button(tr("common.close")) { dismiss() }
                    .buttonStyle(.glass)
                    .controlSize(.large)
            }
        }
        .padding(24)
        .presentationDetents([.fraction(0.4)])
        .sensoryFeedback(trigger: status) { _, status in
            switch status {
            case .saved: .success
            case .failed, .signedOut, .updateRequired: .error
            default: nil
            }
        }
        // On a cold launch the link can come before the session is read and
        // sent to the backend. Waiting is cut short when that takes too long.
        .task(id: isReady) {
            if !isReady { try? await Task.sleep(for: .seconds(10)) }
            guard !Task.isCancelled, !started else { return }
            started = true
            // Its own task, so `isReady` changing later can't cancel the save.
            Task { await save() }
        }
    }

    private var isReady: Bool {
        if app.updateRequired { return true }
        guard app.phase != .loading else { return false }
        return app.user == nil || app.isBackendAuthenticated || !app.isOnline
    }

    private func state(_ title: String, _ message: String, _ symbol: String) -> some View {
        ContentUnavailableView(title, icon: symbol, description: Text(message))
    }

    private func save() async {
        guard !app.updateRequired else { return status = .updateRequired }
        guard !text.isEmpty else { return status = .empty }
        guard app.user != nil else { return status = .signedOut }
        if await capture.saveText(text) != nil {
            status = .saved
            try? await Task.sleep(for: .seconds(1.2))
            dismiss()
        } else {
            capture.alert = nil
            status = .failed
        }
    }
}
