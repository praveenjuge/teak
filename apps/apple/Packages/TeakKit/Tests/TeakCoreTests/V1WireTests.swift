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

    struct Entry: Decodable, Sendable {
        let answers: [Sample]?
        let bodies: [Sample]?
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
