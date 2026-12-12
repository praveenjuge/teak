import Foundation
import Testing
@testable import TeakCore

/// Reads every sample in `v1Samples.json` (made from the `/v1` Effect Schemas by `packages/api`) into its generated
/// model, writes it back, and expects what the generator says the model keeps. Android's `V1WireTest` reads the same
/// samples.
@Suite(.english) struct V1WireTests {
    struct Sample: Decodable, Sendable {
        let sent: JSONValue
        let kept: JSONValue
    }

    struct QuerySample: Decodable, Sendable {
        let sent: JSONValue
        /// `[name, value]` pairs, as the API's own string-tree codec writes the query.
        let items: [[String]]
    }

    struct Entry: Decodable, Sendable {
        let answers: [Sample]?
        let bodies: [Sample]?
        let queries: [QuerySample]?
    }

    static let samples = Fixtures.load("v1Samples", as: [String: Entry].self)
    static let operations = Dictionary(uniqueKeysWithValues: V1Wire.Operations.all.map { ($0.id, $0) })

    @Test func everySampledOperationIsGenerated() {
        #expect(Self.operations.count > 100)
        for id in Self.samples.keys {
            #expect(Self.operations[id] != nil, "no V1Wire.Operations.\(id)")
        }
    }

    @Test(arguments: samples.keys.sorted())
    func samplesReadAndWriteBack(id: String) throws {
        let operation = try #require(Self.operations[id])
        let entry = try #require(Self.samples[id])
        for (index, sample) in (entry.answers ?? []).enumerated() {
            try check(sample, "\(id) answers[\(index)]", rewrite: operation.rewriteAnswer)
        }
        for (index, sample) in (entry.bodies ?? []).enumerated() {
            try check(sample, "\(id) bodies[\(index)]", rewrite: operation.rewriteBody)
        }
    }

    @Test(arguments: samples.filter { $0.value.queries != nil }.keys.sorted())
    func querySamplesWriteTheItemsTheAPIReads(id: String) throws {
        let type = try #require(V1Wire.queries[id], "no V1Wire.queries[\(id)]")
        for (index, sample) in (Self.samples[id]?.queries ?? []).enumerated() {
            let written = try Self.items(type, sample.sent.jsonData())
            #expect(written.map { [$0.name, $0.value] } == sample.items, "\(id) queries[\(index)]")
        }
    }

    private static func items<Query: V1Wire.Query & Decodable>(_ type: Query.Type, _ data: Data) throws -> [V1Wire.QueryItem] {
        try JSONDecoder().decode(type, from: data).items
    }

    @Test func aQueryNumberIsWrittenAsJavaScriptWritesIt() {
        #expect(V1Wire.queryNumber(1.7e12) == "1700000000000")
        #expect(V1Wire.queryNumber(1.5) == "1.5")
        #expect(V1Wire.queryNumber(1e-5) == "0.00001")
        #expect(V1Wire.queryNumber(-3) == "-3")
        // Whole numbers past 1e15, as JavaScript's `String(number)` writes them.
        #expect(V1Wire.queryNumber(1e15) == "1000000000000000")
        #expect(V1Wire.queryNumber(-1e15) == "-1000000000000000")
        #expect(V1Wire.queryNumber(1e16) == "10000000000000000")
        #expect(V1Wire.queryNumber(9_007_199_254_740_994) == "9007199254740994")
        #expect(V1Wire.queryNumber(0x1p60) == "1152921504606847000")
        #expect(V1Wire.queryNumber(1e19) == "10000000000000000000")
    }

    @Test func aRequestCarriesItsPathParametersQueryAndBody() {
        let read = V1Wire.Requests.getCard(cardId: "a/b", query: .init(includeTrashed: true))
        #expect(read.operation == V1Wire.Operations.getCard)
        #expect(read.path == "/v1/cards/a%2Fb")
        #expect(read.query == [V1Wire.QueryItem("includeTrashed", "true")])
        let list = V1Wire.Requests.listCards(query: .init(limit: 20, type: [.link, .image]))
        #expect(list.query.map { [$0.name, $0.value] } == [["limit", "20"], ["type", "link"], ["type", "image"]])
        let write = V1Wire.Requests.setCardFavorite(cardId: "abc", body: .init(isFavorited: true))
        #expect(write.query.isEmpty)
        #expect(write.body?.isFavorited == true)
    }

    @Test func aRefusalCodeReadsAsAnErrorCodeAndANewOneIsKept() throws {
        let known = try JSONDecoder().decode(V1Wire.ApiError.self, from: Data(#"{"code":"PIN_LIMIT_REACHED","error":"x"}"#.utf8))
        #expect(known.code == .pinLimitReached)
        let new = try JSONDecoder().decode(V1Wire.ApiError.self, from: Data(#"{"code":"SOMETHING_NEW","error":"x","retryAt":null}"#.utf8))
        #expect(new.code == .unknown("SOMETHING_NEW"))
    }

    @Test func anEnumValueThisVersionDoesNotKnowReadsAsUnknown() throws {
        let json = #"{"id":"f","name":"Reading","color":"chartreuse","kind":"smart","createdAt":1,"updatedAt":2}"#
        let folder = try JSONDecoder().decode(V1Wire.Folder.self, from: Data(json.utf8))
        #expect(folder.color == .unknown("chartreuse"))
        #expect(folder.color?.rawValue == "chartreuse")
        #expect(folder.kind == .smart)
    }

    @Test func aClearableBodyFieldSendsNullAndOneLeftOutSendsNothing() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let cleared = try encoder.encode(V1Wire.FolderUpdateRequest(color: .clear))
        #expect(String(decoding: cleared, as: UTF8.self) == #"{"color":null}"#)
        let set = try encoder.encode(V1Wire.FolderUpdateRequest(name: "Reading", color: .init(.teal)))
        #expect(String(decoding: set, as: UTF8.self) == #"{"color":"teal","name":"Reading"}"#)
        let note = try encoder.encode(V1Wire.HighlightUpdateRequest(note: .clear))
        #expect(String(decoding: note, as: UTF8.self) == #"{"note":null}"#)
    }

    @Test func anOperationFillsItsPathOneSegmentPerParameter() {
        #expect(V1Wire.Operations.setCardFavorite.path(["cardId": "a/b c"]) == "/v1/cards/a%2Fb%20c/favorite")
        #expect(V1Wire.Operations.getCard.path(["cardId": ".."]) == "/v1/cards/%2E%2E")
    }

    private func check(
        _ sample: Sample,
        _ label: String,
        rewrite: (Data, JSONDecoder, JSONEncoder) throws -> Data
    ) throws {
        let written: Data
        do {
            written = try rewrite(sample.sent.jsonData(), JSONDecoder(), JSONEncoder())
        } catch {
            Issue.record("\(label) didn't read: \(error)\n\(sample.sent.jsonString)")
            return
        }
        let actual = try JSONSerialization.jsonObject(with: written, options: .fragmentsAllowed)
        let expected = sample.kept.foundationValue
        #expect((actual as AnyObject).isEqual(expected), "\(label) wrote\n\(String(decoding: written, as: UTF8.self))\nnot\n\(sample.kept.jsonString)")
    }

    @Test func anOpenJSONFieldKeepsNumbersAndBooleansApart() throws {
        let values = try JSONDecoder().decode([JSONValue].self, from: Data("[1, 0, true, false, 2.5, null]".utf8))
        #expect(values == [.number(1), .number(0), .bool(true), .bool(false), .number(2.5), .null])
        #expect(try JSONValue.encoding(V1Wire.CreateUploadRequest(fileName: "a.png", fileSize: 1, mimeType: "image/png"))
            == ["fileName": "a.png", "fileSize": 1.0, "mimeType": "image/png"])
    }
}
