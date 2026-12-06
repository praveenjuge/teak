import Foundation

public struct UploadItem: Sendable, Hashable {
    public var fileURL: URL
    public var fileName: String
    public var mimeType: String?
    public var fileSize: Int?

    public init(fileURL: URL, fileName: String? = nil, mimeType: String? = nil, fileSize: Int? = nil) {
        self.fileURL = fileURL
        self.fileName = fileName ?? fileURL.lastPathComponent
        self.mimeType = mimeType
        self.fileSize = fileSize
    }
}

public protocol FileUploadTransport: Sendable {
    func put(_ file: URL, to url: URL, contentType: String) async throws -> (status: Int, etag: String?)
}

public struct URLSessionFileUpload: FileUploadTransport {
    let session: URLSession

    public init(session: URLSession = URLSession(configuration: .ephemeral)) {
        self.session = session
    }

    public func put(_ file: URL, to url: URL, contentType: String) async throws -> (status: Int, etag: String?) {
        var request = URLRequest(url: url, timeoutInterval: 300)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let (_, response) = try await session.upload(for: request, fromFile: file)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (http.statusCode, http.value(forHTTPHeaderField: "ETag"))
    }
}

/// Saves a file as a card: `POST /v1/uploads` says where to put it, the file goes there, and `POST /v1/cards`
/// makes the card from it. Teak reads the file's size, length and pictures itself once it's saved.
public struct UploadPipeline: Sendable {
    /// Where to put the file, and the key that names it once it's there.
    struct Target: Decodable, Sendable {
        let fileKey: String
        let uploadUrl: String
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
        let target = try await api.send(V1.createUpload(fileName: item.fileName, fileSize: size, mimeType: mimeType))
        guard let uploadURL = URL(string: target.uploadUrl), ["https", "http"].contains(uploadURL.scheme ?? "")
        else { throw TeakError(message: tr("native.errors.prepareUpload")) }

        let etag = try await put(item.fileURL, to: uploadURL, contentType: mimeType)

        var card: JSONObject = [
            "fileKey": .string(target.fileKey),
            "fileName": .string(item.fileName),
            "fileSize": .number(size),
            "mimeType": .string(mimeType),
        ]
        if let etag { card["fileEtag"] = .string(etag) }
        let created = try await api.send(V1.createCard(card))
        ItemProviders.discard(item)
        return created.cardId
    }

    func put(_ file: URL, to url: URL, contentType: String) async throws -> String? {
        for delay in retryDelays {
            if case let .uploaded(etag) = try await attemptPut(file, to: url, contentType: contentType) { return etag }
            try await Task.sleep(for: delay)
        }
        switch try await attemptPut(file, to: url, contentType: contentType) {
        case let .uploaded(etag): return etag
        case let .retryable(error): throw error
        }
    }

    private enum PutAttempt {
        case uploaded(etag: String?)
        case retryable(any Error)
    }

    private func attemptPut(_ file: URL, to url: URL, contentType: String) async throws -> PutAttempt {
        do {
            let (status, etag) = try await transport.put(file, to: url, contentType: contentType)
            if (200..<300).contains(status) { return .uploaded(etag: etag) }
            let failure = TeakError(message: tr("native.errors.uploadStatus", String(status)))
            guard Self.isRetryable(status: status) else { throw failure }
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
