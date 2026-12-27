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
}

public struct URLSessionFileUpload: FileUploadTransport {
    let session: URLSession

    public init(session: URLSession = URLSession(configuration: .ephemeral)) {
        self.session = session
    }

    public func put(_ file: URL, to url: URL, contentType: String) async throws -> StoredFile {
        var request = URLRequest(url: url, timeoutInterval: 300)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let (answer, response) = try await session.upload(for: request, fromFile: file)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return StoredFile(status: http.statusCode, etag: http.value(forHTTPHeaderField: "ETag"), answer: answer)
    }
}

/// Saves a file as a card: `POST /v1/uploads` says where to put it, and Teak makes the card as the file lands,
/// even if the app stops there. Without a card in the upload's answer, `POST /v1/cards` makes it or says why not. Teak reads the file's size, length and pictures itself once it's saved.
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
        let target = try await api.send(V1.createUpload(
            fileName: item.fileName, fileSize: size, mimeType: mimeType, card: V1Wire.UploadCard(saveId: item.saveId)))
        // An earlier try already made the card, and only its answer was lost.
        if let cardId = target.cardId {
            ItemProviders.discard(item)
            return cardId
        }
        guard let uploadURL = URL(string: target.uploadUrl), ["https", "http"].contains(uploadURL.scheme ?? "")
        else { throw TeakError(message: tr("native.errors.prepareUpload")) }

        let stored = try await put(item.fileURL, to: uploadURL, contentType: mimeType)
        if let cardId = stored.cardId {
            ItemProviders.discard(item)
            return cardId
        }

        let card = V1Wire.CreateCardRequest(fileEtag: stored.etag, fileKey: target.fileKey, fileName: item.fileName,
                                            fileSize: Double(size), mimeType: mimeType)
        let created = try await api.send(V1.createCard(card))
        ItemProviders.discard(item)
        return created.cardId
    }

    func put(_ file: URL, to url: URL, contentType: String) async throws -> StoredFile {
        for delay in retryDelays {
            if case let .uploaded(stored) = try await attemptPut(file, to: url, contentType: contentType) { return stored }
            try await Task.sleep(for: delay)
        }
        switch try await attemptPut(file, to: url, contentType: contentType) {
        case let .uploaded(stored): return stored
        case let .retryable(error): throw error
        }
    }

    private enum PutAttempt {
        case uploaded(StoredFile)
        case retryable(any Error)
    }

    private func attemptPut(_ file: URL, to url: URL, contentType: String) async throws -> PutAttempt {
        do {
            let stored = try await transport.put(file, to: url, contentType: contentType)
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
