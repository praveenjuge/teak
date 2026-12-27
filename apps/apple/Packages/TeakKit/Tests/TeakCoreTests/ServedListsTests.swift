import Foundation
import Testing
@testable import TeakCore

private final class ListsBackend: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [(Int, String?, Data)]
    private var _held: [String?] = []

    init(_ answers: [(Int, String?, Data)]) { self.answers = answers }

    /// The `If-None-Match` of each request.
    var held: [String?] { lock.withLock { _held } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        #expect(request.url?.absoluteString == "https://api.invalid/api/client-lists/v1.json")
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        let answer = lock.withLock { () -> (Int, String?, Data)? in
            _held.append(request.value(forHTTPHeaderField: "If-None-Match"))
            return answers.isEmpty ? nil : answers.removeFirst()
        }
        guard let (status, etag, data) = answer else { throw URLError(.notConnectedToInternet) }
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                      headerFields: etag.map { ["ETag": $0] })!)
    }
}

private final class InUse: @unchecked Sendable {
    private let lock = NSLock()
    private var _lists: [ServedLists] = []
    var lists: [ServedLists] { lock.withLock { _lists } }
    func use(_ lists: ServedLists) { lock.withLock { _lists.append(lists) } }
}

/// The document as the backend writes it: the generated constants hold the same lists under the same names.
private func served(_ changes: [String: Any?] = [:]) throws -> Data {
    let url = repositoryRoot.appending(path: "apps/apple/Packages/TeakKit/Sources/TeakCore/Resources/SharedConstants.json")
    var lists = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    lists["version"] = "1"
    lists["somethingNew"] = ["a": 1]
    for (key, value) in changes { lists[key] = value }
    return try JSONSerialization.data(withJSONObject: lists)
}

private func withAlias(_ word: String, _ type: String) throws -> Data {
    try served(["cardTypeAliases": SharedConstants.shared.cardTypeAliases.merging([word: type]) { $1 }])
}

@Suite(.english) struct ServedListsTests {
    private let group = "group.test.lists.\(UUID().uuidString)"
    private let start = Date(timeIntervalSince1970: 1_000_000)

    private var config: TeakConfig {
        TeakConfig(apiURL: URL(string: "https://api.invalid/api")!, webURL: URL(string: "https://web.invalid")!,
                   appGroup: group, keychainAccessGroup: nil, posthogToken: nil, environment: "test")
    }

    private func cleanUp() { UserDefaults(suiteName: group)?.removePersistentDomain(forName: group) }

    @Test func aServedListIsUsedAndKeptForTheNextStart() async throws {
        defer { cleanUp() }
        let inUse = InUse()
        let backend = ListsBackend([(200, "\"a\"", try withAlias("zine", "document"))])
        #expect(ServedListsStore.savedLists(config: config) == nil)
        await ServedListsStore(config: config, transport: backend, use: inUse.use).refresh(now: start)
        #expect(inUse.lists.map { $0.cardTypeAliases["zine"] } == ["document"])
        #expect(ServedListsStore.savedLists(config: config)?.cardTypeAliases["zine"] == "document")
    }

    @Test func itAsksAgainOnlyWhenOldAndKeepsAnUnchangedAnswer() async throws {
        defer { cleanUp() }
        let backend = ListsBackend([(200, "\"a\"", try withAlias("zine", "document")), (304, "\"a\"", Data())])
        let store = ServedListsStore(config: config, transport: backend, use: { _ in })
        await store.refresh(now: start)
        await store.refresh(now: start.addingTimeInterval(ServedListsStore.freshFor - 1))
        #expect(backend.held == [nil])
        let later = start.addingTimeInterval(ServedListsStore.freshFor)
        await store.refresh(now: later)
        await store.refresh(now: later.addingTimeInterval(1))
        #expect(backend.held == [nil, "\"a\""])
        #expect(ServedListsStore.savedLists(config: config)?.cardTypeAliases["zine"] == "document")
    }

    @Test func aFailureKeepsTheListsAndTriesSooner() async throws {
        defer { cleanUp() }
        let backend = ListsBackend([(200, "\"a\"", try withAlias("zine", "document")), (500, nil, Data("{}".utf8))])
        let store = ServedListsStore(config: config, transport: backend, use: { _ in })
        await store.refresh(now: start)
        let later = start.addingTimeInterval(ServedListsStore.freshFor)
        await store.refresh(now: later)
        await store.refresh(now: later.addingTimeInterval(ServedListsStore.retryAfter))
        #expect(backend.held == [nil, "\"a\"", "\"a\""])
        #expect(ServedListsStore.savedLists(config: config)?.cardTypeAliases["zine"] == "document")
    }

    @Test func anAnswerThisVersionCantReadIsRefused() async throws {
        defer { cleanUp() }
        let inUse = InUse()
        for changes: [String: Any?] in [["fileFormats": nil], ["fileFormats": [Any]()], ["cardTypeAliases": ["a"]]] {
            #expect(ServedLists.read(try served(changes)) == nil)
        }
        let backend = ListsBackend([(200, "\"a\"", try served(["fileFormats": [Any]()]))])
        await ServedListsStore(config: config, transport: backend, use: inUse.use).refresh(now: start)
        #expect(inUse.lists.isEmpty)
        #expect(ServedListsStore.savedLists(config: config) == nil)
    }

    /// The word is one no other test types, since they run beside this one.
    @Test func searchReadsTheListsInUse() throws {
        #expect(SearchQualifiers.parse("type:zinetest").qualifiers.isEmpty)
        ServedLists.use(try #require(ServedLists.read(withAlias("zinetest", "document"))))
        defer { ServedLists.use(.builtIn) }
        #expect(SearchQualifiers.parse("type:zinetest").qualifiers == [SearchQualifier(.type, "document")])
    }
}
