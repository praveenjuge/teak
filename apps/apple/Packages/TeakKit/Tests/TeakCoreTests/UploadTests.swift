import Foundation
import Testing
@testable import TeakCore

private let apiURL = URL(string: "https://api.example.test")!

private func file(_ name: String, bytes: Int = 1024) -> URL {
    let url = Fixture.tempDirectory().appending(path: name)
    FileManager.default.createFile(atPath: url.path, contents: Data(count: bytes))
    return url
}

private func backend(putStatuses: [Int] = [200], prepared: [String: Any] = [:], putAnswer: [String: Any] = [:], create: (Int, [String: Any]) = (201, ["cardId": "card_1", "status": "created", "appUrl": "https://teakvault.com/app/cards/card_1"]))
    -> ScriptedTransport {
    let puts = Counter()
    nonisolated(unsafe) let create = create
    nonisolated(unsafe) let prepared = prepared
    nonisolated(unsafe) let putAnswer = putAnswer
    return ScriptedTransport { request, body in
        if request.httpMethod == "PUT" {
            let index = puts.next()
            return (putStatuses[min(index, putStatuses.count - 1)], putAnswer)
        }
        switch route(request) {
        case "POST v1/uploads":
            let target: [String: Any] = ["fileKey": "users/u/file/a.png", "uploadUrl": "https://files.example/put?sig=1",
                                         "expiresIn": 900, "maxFileSize": 104_857_600, "method": "PUT"]
            return (201, target.merging(prepared) { _, made in made })
        case "POST v1/cards":
            return create
        default:
            return (404, [:])
        }
    }
}

private func pipeline(_ transport: ScriptedTransport) -> UploadPipeline {
    UploadPipeline(api: TeakAPI(baseURL: apiURL, transport: transport) { _ in "token" },
                   transport: transport, retryDelays: [.zero, .zero])
}

@Suite(.english) struct UploadTests {
    @Test func returnsTheCardTeakMadeAsTheFileLanded() async throws {
        let transport = backend(putAnswer: ["ok": true, "data": ["cardId": "card_9", "key": "users/u/file/a.png"]])
        let item = UploadItem(fileURL: file("photo.png"))
        #expect(try await pipeline(transport).upload(item) == "card_9")
        #expect(transport.requests.map { $0.0.httpMethod } == ["POST", "PUT"])
        let card = transport.requests[0].1["card"] as? [String: Any]
        #expect(card?["saveId"] as? String == item.saveId)
    }

    @Test func returnsTheCardAnEarlierTryMade() async throws {
        let transport = backend(prepared: ["cardId": "card_9", "appUrl": "https://teakvault.com/app/cards/card_9"])
        #expect(try await pipeline(transport).upload(UploadItem(fileURL: file("photo.png"))) == "card_9")
        #expect(transport.count == 1)
    }

    @Test func asksWhereToPutTheFileThenMakesTheCardWhenTheUploadNamesNone() async throws {
        let transport = backend()
        let item = UploadItem(fileURL: file("photo.png"), mimeType: "application/octet-stream")
        #expect(try await pipeline(transport).upload(item) == "card_1")

        let steps = transport.requests
        #expect(steps.map { route($0.0).isEmpty ? $0.0.httpMethod! : route($0.0) }
            == ["POST v1/uploads", "PUT", "POST v1/cards"])
        let prepare = steps[0].1
        #expect(prepare["mimeType"] as? String == "image/png")
        #expect(prepare["fileName"] as? String == "photo.png")
        #expect(prepare["fileSize"] as? Double == 1024)
        #expect(steps[1].0.value(forHTTPHeaderField: "Content-Type") == "image/png")
        let create = steps[2].1
        #expect(create["fileKey"] as? String == "users/u/file/a.png")
        #expect(create["fileEtag"] as? String == "\"etag-1\"")
        #expect(create["source"] == nil, "the server credits the app that `Teak-Client` names")
        #expect(steps[2].0.value(forHTTPHeaderField: "Teak-Client") == "apple")
    }

    @Test func retriesTransientUploadFailures() async throws {
        let transport = backend(putStatuses: [503, 429, 200])
        #expect(try await pipeline(transport).upload(UploadItem(fileURL: file("a.png"))) == "card_1")
        #expect(transport.requests.filter { $0.0.httpMethod == "PUT" }.count == 3)
    }

    @Test func doesNotRetryARejectedUpload() async throws {
        let transport = backend(putStatuses: [403])
        await #expect(throws: TeakError.self) { try await pipeline(transport).upload(UploadItem(fileURL: file("a.png"))) }
        #expect(transport.requests.filter { $0.0.httpMethod == "PUT" }.count == 1)
        #expect(!transport.requests.contains { route($0.0) == "POST v1/cards" })
    }

    @Test func rejectsUnsupportedAndOversizedFilesBeforeAnyNetworkWork() async throws {
        let transport = backend()
        await #expect(throws: TeakError(code: TeakError.unsupportedType, message: tr("errors.cards.UNSUPPORTED_TYPE"))) {
            try await pipeline(transport).upload(UploadItem(fileURL: file("animation.riv")))
        }
        let big = UploadItem(fileURL: file("a.zip"), fileSize: TeakLimits.maxFileSize + 1)
        await #expect(throws: TeakError.card(code: TeakError.fileTooLarge, message: nil)) {
            try await pipeline(transport).upload(big)
        }
        #expect(transport.count == 0)
    }

    private func partsBackend(missing: [Int], done: [String: Any] = [:]) -> ScriptedTransport {
        let first = Counter()
        nonisolated(unsafe) let done = done
        return ScriptedTransport { request, _ in
            if request.httpMethod == "PUT" { return (first.next() == 0 ? 503 : 200, [:]) }
            switch route(request) {
            case "POST v1/uploads/multipart":
                return (200, ["sessionId": "s1", "uploadKey": "users/u/file/a.mp4", "partSize": 8 * 1024 * 1024,
                              "uploadedParts": [Int](),
                              "partUrls": missing.map { ["partNumber": $0, "uploadUrl": "https://files.example/part/\($0)"] }])
            case "POST v1/uploads/multipart/s1/parts": return (200, [:])
            case "POST v1/uploads/multipart/s1/complete":
                return (200, ["uploadKey": "users/u/file/a.mp4", "etag": "\"whole\"", "size": 1]
                    .merging(done) { _, made in made })
            case "POST v1/cards": return (201, ["cardId": "card_1", "status": "created", "appUrl": "https://teakvault.com"])
            default: return (404, [:])
            }
        }
    }

    @Test func aLargeFileGoesUpInPartsAndOnlyTheMissingOnes() async throws {
        let mebibyte = 1024 * 1024
        let transport = partsBackend(missing: [2, 3], done: ["cardId": "card_9"])
        let item = UploadItem(fileURL: file("clip.mp4", bytes: 17 * mebibyte))
        #expect(try await pipeline(transport).upload(item) == "card_9")
        let steps = transport.requests
        #expect(steps.first.map { route($0.0) } == "POST v1/uploads/multipart")
        #expect(steps.last.map { route($0.0) } == "POST v1/uploads/multipart/s1/complete")
        #expect(steps.filter { $0.0.httpMethod == "PUT" }.count == 3, "two parts, and one tried again")
        let sizes = steps.filter { route($0.0).hasSuffix("/parts") }
            .map { [$0.1["partNumber"] as? Int, $0.1["size"] as? Int] }
        #expect(Set(sizes) == [[2, 8 * mebibyte], [3, mebibyte]])
        #expect((steps[0].1["card"] as? [String: Any])?["saveId"] as? String == item.saveId)
    }

    @Test func makesTheCardWhenTheFinishedUploadNamesNone() async throws {
        let transport = partsBackend(missing: [1])
        #expect(try await pipeline(transport).upload(UploadItem(fileURL: file("clip.mp4", bytes: 8 * 1024 * 1024))) == "card_1")
        #expect(transport.requests.last?.1["fileEtag"] as? String == "\"whole\"")
    }

    @Test func surfacesTheCardLimit() async throws {
        let transport = backend(create: (403, ["code": "CARD_LIMIT_REACHED", "error": "Card limit reached"]))
        do {
            _ = try await pipeline(transport).upload(UploadItem(fileURL: file("a.png")))
            Issue.record("Expected the card limit")
        } catch let error as TeakError {
            #expect(error.isCardLimit)
            #expect(error.message == "Card limit reached. Please upgrade to Pro for unlimited cards.")
        }
    }
}

@Suite(.english) struct ShareImportTests {
    private func importer(failing: Set<String> = []) -> ShareImporter {
        ShareImporter(
            createText: { text in
                if failing.contains(text) { throw TeakError(message: "Nope") }
                return "card-\(text)"
            },
            upload: { item in
                if failing.contains(item.fileName) { throw TeakError(message: "Upload broke") }
                return "card-\(item.fileName)"
            })
    }

    private let a = URL(fileURLWithPath: "/tmp/a.png")

    @Test func savesEverythingAndDropsRepeats() async {
        let result = await importer().importItems(
            [.text("https://example.com"), .text(" https://example.com "), .file(UploadItem(fileURL: a))],
            isAuthenticated: true)
        #expect(result.createdCardIds == ["card-https://example.com", "card-a.png"])
        #expect(result.isComplete)
        #expect(result.summary == "Saved 2 items")
    }

    @Test func reportsAPartialSave() async {
        let result = await importer(failing: ["b"]).importItems([.text("a"), .text("b")], isAuthenticated: true)
        #expect(result.isPartial)
        #expect(result.summary == "Saved 1 of 2")
        #expect(result.failures == [.init(reason: .createFailed, message: "Nope")])
    }

    @Test func savesAtMostTheUploadLimit() async {
        let items = (1...(TeakLimits.maxFilesPerUpload + 2)).map { SharedItem.text("item \($0)") }
        let result = await importer().importItems(items, isAuthenticated: true)
        #expect(result.successfulItems == TeakLimits.maxFilesPerUpload)
        #expect(result.failures.filter { $0.reason == .tooManyItems }.count == 2)
    }

    @Test func asksToSignInWhenSignedOut() async {
        let result = await importer().importItems([.text("a")], isAuthenticated: false)
        #expect(result.needsSignIn)
        #expect(result.createdCardIds.isEmpty)
    }

    @Test func asksToSignInWhenTheSessionEndsMidImport() async {
        let importer = ShareImporter(createText: { _ in throw TeakError.signedOut }, upload: { _ in "card" })
        let result = await importer.importItems([.text("a")], isAuthenticated: true)
        #expect(result.needsSignIn)
        #expect(result.failures == [.init(reason: .unauthenticated, message: "Sign in to save shared content.")])
    }

    @Test func refusesFilesOverTheLimit() async {
        let big = UploadItem(fileURL: a, fileSize: TeakLimits.maxFileSize + 1)
        let result = await importer().importItems([.file(big)], isAuthenticated: true)
        #expect(result.failures.first?.reason == .fileTooLarge)
    }
}

@Suite(.english) struct TeakAPITests {
    private func call(_ status: Int, _ json: Any) async throws -> NoContent {
        nonisolated(unsafe) let json = json
        let transport = ScriptedTransport { _, _ in (status, json) }
        return try await TeakAPI(baseURL: apiURL, transport: transport) { _ in nil }.send(V1.deleteAccount)
    }

    @Test func sendsTheBodyAndTheAppsNameToTheRoute() async throws {
        let transport = ScriptedTransport { _, _ in (200, ["locale": "fr"]) }
        _ = try await TeakAPI(baseURL: apiURL, transport: transport, client: TeakAPI.shareClient) { _ in "token" }
            .send(V1.setLocale("fr"))
        let (request, body) = transport.requests[0]
        #expect(request.httpMethod == "PATCH")
        #expect(request.url?.absoluteString == "https://api.example.test/v1/me")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer token")
        #expect(request.value(forHTTPHeaderField: "Teak-Client") == "share_intent")
        #expect(body as? [String: String] == ["locale": "fr"])
    }

    @Test func repeatsAQueryParameterForEachValueAndEscapesIds() async throws {
        let transport = ScriptedTransport { _, _ in (200, ["items": [], "pageInfo": ["hasMore": false, "nextCursor": NSNull()]]) }
        let api = TeakAPI(baseURL: apiURL, transport: transport) { _ in nil }
        var query: QueryParams = ["q": "a+b"]
        query[all: "type"] = ["image", "link"]
        _ = try await api.send(V1.listCards(query))
        #expect(transport.requests[0].0.url?.absoluteString
            == "https://api.example.test/v1/cards?include=metadata,processing&q=a%2Bb&type=image&type=link")
        _ = try? await api.send(V1.card("../me"))
        #expect(transport.requests[1].0.url?.path() == "/v1/cards/%2E%2E%2Fme")
    }

    @Test func readsAMissingCardAsNone() async throws {
        let transport = ScriptedTransport { _, _ in (404, ["code": "NOT_FOUND", "error": "Card not found"]) }
        #expect(try await TeakAPI(baseURL: apiURL, transport: transport) { _ in nil }.send(V1.card("card_1")) == nil)
    }

    @Test func makesTheAccountOnceWhenItHasNoneYet() async throws {
        let made = Counter()
        let transport = ScriptedTransport { _, _ -> (Int, Any) in
            made.count == 0
                ? (403, ["code": "ACCOUNT_UNAVAILABLE", "error": "No account", "reason": "missing_mapping"])
                : (204, NSNull())
        }
        _ = try await TeakAPI(baseURL: apiURL, transport: transport, bootstrap: { _ = made.next() }) { _ in "token" }
            .send(V1.deleteAccount)
        #expect(made.count == 1)
        #expect(transport.count == 2)
    }

    @Test func keepsTheServersCodeAndMessage() async {
        await #expect(throws: TeakError(code: "RATE_LIMITED", message: "Slow down")) {
            try await call(429, ["code": "RATE_LIMITED", "error": "Slow down"])
        }
    }

    @Test func wordsKnownCodesInTheAppsLanguage() async {
        await #expect(throws: TeakError(code: "DUPLICATE_NAME", message: "A folder with this name already exists")) {
            try await call(409, ["code": "DUPLICATE_NAME", "error": "Server words"])
        }
        #expect(TeakError.card(code: "TOO_MANY_FILES", message: nil).message
            == "Too many files selected. You can upload up to \(TeakLimits.maxFilesPerUpload) files at a time.")
        #expect(TeakError.card(code: "NOT_FOUND", message: "Tag not found").message == "Tag not found")
    }

    @Test func wordsFolderErrorsSentWithAGeneralCode() {
        #expect(TeakError.localizedFolderMessage("Smart folders don't show Trash. To search for the word, put it in quotes")
            == "Smart folders don't show Trash. To search for the word, put it in quotes")
        #expect(TeakError.localizedFolderMessage("Smart folder searches can be at most 500 characters")
            == "Smart folder searches can be at most 500 characters")
        #expect(TeakError.localizedFolderMessage("Add a search for the smart folder") == "Add a search for the smart folder")
        #expect(TeakError.localizedFolderMessage("Something else") == nil)
    }

    @Test func showsTheGeneralMessageForAServerFailure() async {
        await #expect(throws: TeakError(code: "INTERNAL_ERROR", message: TeakMessages.genericFailure)) {
            try await call(500, ["code": "INTERNAL_ERROR", "error": "Something went wrong"])
        }
    }

    @Test func asksForAFreshTokenOnceWhenTheFirstIsRefused() async throws {
        let transport = ScriptedTransport { request, _ -> (Int, Any) in
            request.value(forHTTPHeaderField: "Authorization") == "Bearer fresh"
                ? (200, ["count": 0, "more": false] as [String: Any]) : (401, ["code": "UNAUTHENTICATED", "error": "Sign in"] as [String: Any])
        }
        _ = try await TeakAPI(baseURL: apiURL, transport: transport) { forceRefresh in
            forceRefresh ? "fresh" : "stale"
        }.send(V1.trashCount)
        #expect(transport.requests.map { $0.0.value(forHTTPHeaderField: "Authorization") } == ["Bearer stale", "Bearer fresh"])

        let refused = ScriptedTransport { _, _ in (401, ["code": "UNAUTHENTICATED", "error": "Sign in"]) }
        await #expect(throws: TeakError.signedOut) {
            _ = try await TeakAPI(baseURL: apiURL, transport: refused) { _ in "token" }.send(V1.trashCount)
        }
        #expect(refused.count == 2)
    }

    @Test func reportsAnOfflineDevice() async {
        let transport = ScriptedTransport { _, _ in throw URLError(.notConnectedToInternet) }
        await #expect(throws: TeakError.offline) {
            _ = try await TeakAPI(baseURL: apiURL, transport: transport) { _ in nil }.send(V1.trashCount)
        }
    }

    @Test func ignoresOtherOrigins() {
        #expect(TeakConfig.trustedAPIURL("https://happy-otter-123.convex.site") == nil)
        #expect(TeakConfig.trustedAPIURL("https://evil.example.com") == nil)
    }

    @Test func trustsTeaksEdgeProxy() {
        #expect(TeakConfig.trustedAPIURL("https://teakvault.com/api") == TeakConfig.edgeAPIURL)
        #expect(TeakConfig.trustedAPIURL("https://teakvault.com/api/") == TeakConfig.edgeAPIURL)
        #expect(TeakConfig.trustedAPIURL("https://evil.example.com/api") == nil)
        #expect(TeakConfig.trustedAPIURL("http://teakvault.com/api") == nil)
        #expect(TeakConfig.trustedAPIURL("https://teakvault.com/api?x=1") == nil)
        #expect(TeakConfig.trustedAPIURL("https://happy-otter-123.convex.site/api") == nil)
        #expect(TeakConfig.trustedAPIURL("http://localhost:4615/api")?.absoluteString == "http://localhost:4615/api")
    }

    @Test func callsV1UnderTheEdgeProxysPath() async throws {
        let transport = ScriptedTransport { _, _ in (200, ["count": 0, "more": false]) }
        _ = try await TeakAPI(baseURL: TeakConfig.edgeAPIURL, transport: transport) { _ in nil }.send(V1.trashCount)
        #expect(transport.requests[0].0.url?.absoluteString == "https://teakvault.com/api/v1/trash/count")
    }
}
