import Foundation
import os

/// The library's first page as last read, kept on the device so the next launch opens with cards instead of
/// waiting for them. Signing out erases it.
public final class FirstPageStore: Sendable {
    private struct Saved: Codable, Equatable {
        /// Whose cards they are: another account never opens with them.
        let owner: String
        let page: Data
    }

    private struct State {
        /// Changes when the page is erased, so a read that began before then isn't saved after it.
        var generation = 0
        var saved: Saved?
    }

    private let file: URL
    private let state = OSAllocatedUnfairLock(initialState: State())

    /// In Caches: the system leaves it out of backups and may delete it.
    public init(directory: URL = .cachesDirectory) {
        file = directory.appending(path: "FirstPage.plist")
    }

    var generation: Int { state.withLock { $0.generation } }

    func page(of owner: String) -> Data? {
        guard let data = try? Data(contentsOf: file),
              let saved = try? PropertyListDecoder().decode(Saved.self, from: data), saved.owner == owner else { return nil }
        state.withLock { $0.saved = saved }
        return saved.page
    }

    func save(_ page: Data, of owner: String, since generation: Int) {
        let next = Saved(owner: owner, page: page)
        state.withLock { state in
            guard state.generation == generation, state.saved != next else { return }
            let encoder = PropertyListEncoder()
            encoder.outputFormat = .binary
            guard let data = try? encoder.encode(next), (try? data.write(to: file, options: .atomic)) != nil else { return }
            state.saved = next
        }
    }

    public func clear() {
        state.withLock { state in
            state.generation += 1
            state.saved = nil
            try? FileManager.default.removeItem(at: file)
        }
    }
}
