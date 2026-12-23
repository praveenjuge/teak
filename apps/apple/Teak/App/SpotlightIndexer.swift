import CoreSpotlight
import Foundation
import ImageIO
import TeakCore
import UniformTypeIdentifiers

actor SpotlightIndexer {
    private static let domain = "cards"
    static let thumbnailSize = 300
    private static let batchSize = 50
    private static let refreshInterval: Duration = .seconds(300)

    private struct Ledger: Codable {
        var owner: String?
        var cards: [String: Entry] = [:]
    }

    private struct Entry: Codable {
        let fingerprint: String
        let created: Double
    }

    private let session: TeakSession
    private let searchIndex = CSSearchableIndex.default()
    private let file = URL.applicationSupportDirectory.appending(path: "Spotlight.json")
    private var loaded: Ledger?
    private var inFlight: Set<String> = []
    private var withdrawn: Set<String> = []
    private var lastRefresh: ContinuousClock.Instant?
    /// The latest sign-out's delete. Indexing waits for it, so a delete that
    /// finishes late can't erase the next account's cards.
    private var clearing: Task<Void, Never>?
    private let work: AsyncStream<@Sendable () -> CardIndex.Changes>.Continuation

    init(session: TeakSession) {
        self.session = session
        let (stream, work) = AsyncStream.makeStream(of: (@Sendable () -> CardIndex.Changes).self)
        self.work = work
        Task { [weak self] in
            for await work in stream {
                let changes = work()
                await self?.remove(changes.remove)
                await self?.index(changes.index)
            }
        }
    }


    /// Works out what a library page changes away from the main thread: a long library has a lot of cards.
    nonisolated func apply(_ cards: [CardSummary], left: [String], in query: LibraryQuery) {
        work.yield { CardIndex.changes(cards, left: left, in: query) }
    }

    nonisolated func follow(_ card: Card) {
        guard IndexedCard(card) == nil else { return }
        work.yield { [id = card.id] in CardIndex.Changes(remove: [id]) }
    }

    nonisolated func forget(_ id: String) {
        work.yield { CardIndex.Changes(remove: [id]) }
    }

    func refresh(_ backend: any TeakCaller) async {
        if let lastRefresh, lastRefresh.duration(to: .now) < Self.refreshInterval { return }
        lastRefresh = .now
        var newest: [IndexedCard] = []
        var cursor: String?
        var complete = false
        do {
            while newest.count < CardIndex.refreshCount {
                let page = try await backend.send(V1.listCards(
                    CardIndex.searchArgs("", limit: CardIndex.maxPageSize, cursor: cursor)))
                newest += page.items.compactMap { IndexedCard($0) }
                cursor = page.nextCursor
                if page.isDone || cursor == nil {
                    complete = true
                    break
                }
            }
        } catch {
            lastRefresh = nil
            return
        }
        await index(newest)
        guard let owner = await session.user?.id, ledger().owner == owner else { return }
        await remove(CardIndex.stale(indexed: ledger().cards.mapValues(\.created), newest: newest, complete: complete))
    }

    func removeAll() async {
        loaded = Ledger()
        lastRefresh = nil
        try? FileManager.default.removeItem(at: file)
        let previous = clearing
        let clear = Task {
            await previous?.value
            try? await searchIndex.deleteSearchableItems(withDomainIdentifiers: [Self.domain])
        }
        clearing = clear
        await clear.value
    }


    private func index(_ cards: [IndexedCard]) async {
        await clearing?.value
        guard let owner = await session.user?.id else { return }
        if ledger().owner != owner, !(await adopt(owner)) { return }
        let changed = cards.filter { ledger().cards[$0.id]?.fingerprint != $0.fingerprint && !inFlight.contains($0.id) }
        guard !changed.isEmpty, CSSearchableIndex.isIndexingAvailable() else { return }
        inFlight.formUnion(changed.map(\.id))
        defer {
            inFlight.subtract(changed.map(\.id))
            withdrawn.subtract(changed.map(\.id))
        }
        for start in stride(from: 0, to: changed.count, by: Self.batchSize) {
            await index(Array(changed[start..<min(start + Self.batchSize, changed.count)]), as: owner)
        }
    }

    private func index(_ changed: [IndexedCard], as owner: String) async {
        let thumbnails = await Self.thumbnails(for: changed)
        guard await session.user?.id == owner, ledger().owner == owner else { return }
        let changed = changed.filter { !withdrawn.contains($0.id) }
        guard !changed.isEmpty else { return }
        let items = changed.map { card in
            let entity = CardEntity(card)
            let item = CSSearchableItem(uniqueIdentifier: card.id, domainIdentifier: Self.domain,
                                        attributeSet: entity.attributeSet)
            item.associateAppEntity(entity)
            item.attributeSet.thumbnailData = thumbnails[card.id]
            item.expirationDate = .distantFuture
            return item
        }
        do {
            try await searchIndex.indexSearchableItems(items)
        } catch {
            return
        }
        let late = changed.map(\.id).filter(withdrawn.contains)
        if !late.isEmpty { try? await searchIndex.deleteSearchableItems(withIdentifiers: late) }
        for card in changed where !withdrawn.contains(card.id) {
            loaded?.cards[card.id] = Entry(fingerprint: card.fingerprint, created: card.createdAt)
        }
        save()
    }

    private func remove(_ ids: [String]) async {
        withdrawn.formUnion(ids.filter(inFlight.contains))
        let known = ids.filter { ledger().cards[$0] != nil }
        guard !known.isEmpty else { return }
        do {
            try await searchIndex.deleteSearchableItems(withIdentifiers: known)
        } catch {
            return
        }
        for id in known { loaded?.cards[id] = nil }
        save()
    }

    private func adopt(_ owner: String) async -> Bool {
        guard (try? await searchIndex.deleteSearchableItems(withDomainIdentifiers: [Self.domain])) != nil else { return false }
        loaded = Ledger(owner: owner)
        save()
        return true
    }


    private func ledger() -> Ledger {
        if let loaded { return loaded }
        let stored = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Ledger.self, from: $0) }
        loaded = stored ?? Ledger()
        return loaded ?? Ledger()
    }

    private func save() {
        guard let loaded, let data = try? JSONEncoder().encode(loaded) else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }


    private static func thumbnails(for cards: [IndexedCard]) async -> [String: Data] {
        await withTaskGroup(of: (String, Data?).self) { group in
            for card in cards {
                guard let url = card.thumbnailURL else { continue }
                group.addTask { (card.id, await thumbnail(url)) }
            }
            var result: [String: Data] = [:]
            for await (id, data) in group { result[id] = data }
            return result
        }
    }

    static func thumbnail(_ url: URL, maxPixelSize: Int = thumbnailSize) async -> Data? {
        guard let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
              ] as CFDictionary)
        else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? output as Data : nil
    }
}
