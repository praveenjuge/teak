import Foundation
import Observation
import TeakCore

@MainActor @Observable
final class FoldersModel {
    private(set) var folders: [Folder] = []
    private(set) var isLoaded = false

    @ObservationIgnored private let backend: TeakBackend
    @ObservationIgnored private var task: Task<Void, Never>?

    init(backend: TeakBackend) {
        self.backend = backend
    }

    var manual: [Folder] { folders.filter { !$0.isSmart } }

    func start() {
        guard task == nil else { return }
        task = Task {
            while !Task.isCancelled {
                do {
                    for try await value in backend.subscribe(V1.folders) {
                        folders = value
                        isLoaded = true
                    }
                } catch {
                    try? await Task.sleep(for: .seconds(2))
                }
            }
        }
    }

    func folder(_ id: String) -> Folder? { folders.first { $0.id == id } }

    func create(name: String, smartQuery: String? = nil) async throws -> Folder {
        var args: JSONObject = ["name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines))]
        if let smartQuery {
            args["kind"] = "smart"
            args["query"] = .string(smartQuery)
        }
        return try await backend.send(V1.createFolder(args))
    }

    func rename(_ folder: Folder, to name: String) async throws {
        _ = try await backend.send(V1.updateFolder(folder.id, [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]))
    }

    func update(_ folder: Folder, name: String, query: String) async throws -> Folder {
        try await backend.send(V1.updateFolder(folder.id, [
            "name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
            "query": .string(query.trimmingCharacters(in: .whitespacesAndNewlines)),
        ]))
    }

    func delete(_ folder: Folder) async throws {
        _ = try await backend.send(V1.deleteFolder(folder.id))
    }

    func restore(_ folder: Folder) async throws {
        _ = try await backend.send(V1.restoreFolder(folder.id))
    }

    func setFolders(cardId: String, folderIds: [String]) async throws {
        _ = try await backend.send(V1.setCardFolders(cardId, folderIds))
    }
}
