import Foundation

public struct UploadItem: Sendable, Hashable {
    public var fileURL: URL
    public var fileName: String
    public var mimeType: String?
    public var fileSize: Int?
    /// The same for every try of this file, so trying again never makes a second card.
    let saveId = UUID().uuidString

    public init(fileURL: URL, fileName: String? = nil, mimeType: String? = nil, fileSize: Int? = nil) {
        self.fileURL = fileURL
        self.fileName = fileName ?? fileURL.lastPathComponent
        self.mimeType = mimeType
        self.fileSize = fileSize
    }
}

/// Storage's answer to an uploaded file.
public struct StoredFile: Sendable {
    let status: Int
    let etag: String?
    let answer: Data

    public init(status: Int, etag: String?, answer: Data) {
        self.status = status
        self.etag = etag
        self.answer = answer
    }

    private struct Answer: Decodable {
        struct Made: Decodable { let cardId: String? }
        let data: Made?
    }

    /// The card Teak made as the file landed. The file is in either way, so an answer that can't be read names none.
    var cardId: String? { (try? JSONDecoder().decode(Answer.self, from: answer))?.data?.cardId }
}

public protocol FileUploadTransport: Sendable {
    func put(_ file: URL, to url: URL, contentType: String) async throws -> StoredFile
    func put(_ part: Data, to url: URL, contentType: String) async throws -> StoredFile
}

public struct URLSessionFileUpload: FileUploadTransport {
    let session: URLSession

    public init(session: URLSession = URLSession(configuration: .ephemeral)) {
        self.session = session
    }

    public func put(_ file: URL, to url: URL, contentType: String) async throws -> StoredFile {
        try Self.stored(await session.upload(for: Self.request(url, contentType), fromFile: file))
    }

    public func put(_ part: Data, to url: URL, contentType: String) async throws -> StoredFile {
        try Self.stored(await session.upload(for: Self.request(url, contentType), from: part))
    }

    private static func request(_ url: URL, _ contentType: String) -> URLRequest {
        var request = URLRequest(url: url, timeoutInterval: 300)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        return request
    }

    private static func stored(_ result: (Data, URLResponse)) throws -> StoredFile {
        guard let http = result.1 as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return StoredFile(status: http.statusCode, etag: http.value(forHTTPHeaderField: "ETag"), answer: result.0)
    }
}

/// Saves a file as a card: `POST /v1/uploads` says where to put it, and Teak makes the card as the file lands,
/// even if the app stops there. A large file goes up in parts, a few at a time, and trying again sends only what's missing. Without a card in the upload's answer, `POST /v1/cards` makes it or says why not. Teak reads the file's size, length and pictures itself once it's saved.
public struct UploadPipeline: Sendable {
    struct Target: Sendable {
        let fileKey: String
        let uploadUrl: String
        let cardId: String?
    }

    let api: any TeakCaller
    let transport: any FileUploadTransport
    let retryDelays: [Duration]

    /// The card is credited to the app `api` names in its `Teak-Client`.
    public init(api: any TeakCaller, transport: any FileUploadTransport = URLSessionFileUpload(),
                retryDelays: [Duration] = [.milliseconds(300), .milliseconds(900)]) {
        self.api = api
        self.transport = transport
        self.retryDelays = retryDelays
    }

    public static func validate(_ item: UploadItem) throws -> (format: FileFormat, mimeType: String, size: Int) {
        guard let format = FileFormats.infer(fileName: item.fileName, mimeType: item.mimeType),
              let mimeType = FileFormats.uploadMimeType(fileName: item.fileName, mimeType: item.mimeType)
        else { throw TeakError.card(code: TeakError.unsupportedType, message: nil) }
        let size = item.fileSize ?? (try? item.fileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size > 0 else { throw TeakError(message: tr("native.errors.fileSizeUnreadable")) }
        guard size <= TeakLimits.maxFileSize else {
            throw TeakError.card(code: TeakError.fileTooLarge, message: nil)
        }
        return (format, mimeType, size)
    }

    /// Saves the file as a card and returns its id.
    public func upload(_ item: UploadItem) async throws -> String {
        let (_, mimeType, size) = try Self.validate(item)
        let sent = try await size < TeakLimits.multipartUploadThreshold
            ? sendWhole(item, mimeType: mimeType, size: size)
            : sendInParts(item, mimeType: mimeType, size: size)
        let cardId: String
        switch sent {
        case let .card(made):
            cardId = made
        case let .file(key, etag):
            let card = V1Wire.CreateCardRequest(fileEtag: etag, fileKey: key, fileName: item.fileName,
                                                fileSize: Double(size), mimeType: mimeType)
            cardId = try await api.send(V1.createCard(card)).cardId
        }
        ItemProviders.discard(item)
        return cardId
    }

    private enum Sent {
        /// The card Teak made as the file landed, or one an earlier try made whose answer was lost.
        case card(String)
        case file(key: String, etag: String?)
    }

    private func sendWhole(_ item: UploadItem, mimeType: String, size: Int) async throws -> Sent {
        let target = try await api.send(V1.createUpload(
            fileName: item.fileName, fileSize: size, mimeType: mimeType, card: V1Wire.UploadCard(saveId: item.saveId)))
        if let cardId = target.cardId { return .card(cardId) }
        let url = try Self.address(target.uploadUrl)
        let stored = try await put { try await transport.put(item.fileURL, to: url, contentType: mimeType) }
        return stored.cardId.map { .card($0) } ?? .file(key: target.fileKey, etag: stored.etag)
    }

    private func sendInParts(_ item: UploadItem, mimeType: String, size: Int) async throws -> Sent {
        let changed = try item.fileURL.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        let session = try await api.send(V1.prepareMultipartUpload(V1Wire.PrepareMultipartUploadBody(
            fileName: item.fileName, fileSize: Double(size),
            fileLastModified: ((changed?.timeIntervalSince1970 ?? 0) * 1000).rounded(.down),
            fileType: mimeType, card: V1Wire.UploadCard(saveId: item.saveId))))
        if let cardId = session.cardId { return .card(cardId) }
        try await withThrowingTaskGroup(of: Void.self) { group in
            for (index, part) in session.partUrls.enumerated() {
                if index >= Self.partsAtOnce { try await group.next() }
                group.addTask {
                    try await send(part, of: item.fileURL, in: session, contentType: mimeType)
                }
            }
            try await group.waitForAll()
        }
        let done = try await api.send(V1.completeMultipartUpload(sessionId: session.sessionId))
        return done.cardId.map { .card($0) } ?? .file(key: done.uploadKey, etag: done.etag)
    }

    /// Each part is held in memory while it goes up, and a share extension has little.
    static let partsAtOnce = 3

    private func send(_ part: V1Wire.PrepareMultipartUploadAnswer.PartUrl, of file: URL,
                      in session: V1Wire.PrepareMultipartUploadAnswer, contentType: String) async throws {
        let url = try Self.address(part.uploadUrl)
        let bytes = try Self.read(file, from: (part.partNumber - 1) * session.partSize, count: session.partSize)
        let stored = try await put { try await transport.put(bytes, to: url, contentType: contentType) }
        guard let etag = stored.etag else { throw TeakError(message: tr("native.errors.prepareUpload")) }
        _ = try await api.send(V1.recordMultipartPart(
            sessionId: session.sessionId,
            V1Wire.RecordMultipartPartBody(partNumber: part.partNumber, etag: etag, size: Double(bytes.count))))
    }

    private static func read(_ file: URL, from offset: Int, count: Int) throws -> Data {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(offset))
        return try handle.read(upToCount: count) ?? Data()
    }

    private static func address(_ link: String) throws -> URL {
        guard let url = URL(string: link), ["https", "http"].contains(url.scheme ?? "")
        else { throw TeakError(message: tr("native.errors.prepareUpload")) }
        return url
    }

    private func put(_ send: () async throws -> StoredFile) async throws -> StoredFile {
        for delay in retryDelays {
            if case let .uploaded(stored) = try await attempt(send) { return stored }
            try await Task.sleep(for: delay)
        }
        switch try await attempt(send) {
        case let .uploaded(stored): return stored
        case let .retryable(error): throw error
        }
    }

    private enum PutAttempt {
        case uploaded(StoredFile)
        case retryable(any Error)
    }

    private func attempt(_ send: () async throws -> StoredFile) async throws -> PutAttempt {
        do {
            let stored = try await send()
            if (200..<300).contains(stored.status) { return .uploaded(stored) }
            let failure = TeakError(message: tr("native.errors.uploadStatus", String(stored.status)))
            guard Self.isRetryable(status: stored.status) else { throw failure }
            return .retryable(failure)
        } catch let error as URLError where Self.isRetryable(error) {
            return .retryable(error)
        }
    }

    static func isRetryable(status: Int) -> Bool {
        status == 408 || status == 429 || status >= 500
    }

    static func isRetryable(_ error: URLError) -> Bool {
        error.code != .cancelled
    }
}
