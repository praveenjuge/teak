import ImageIO
import SwiftUI
import TeakUI

#if os(macOS)
import AppKit
typealias PlatformImage = NSImage
extension Image {
    init(platformImage: NSImage) { self.init(nsImage: platformImage) }
}
#else
import UIKit
typealias PlatformImage = UIImage
extension Image {
    init(platformImage: UIImage) { self.init(uiImage: platformImage) }
}
#endif

actor ImagePipeline {
    static let shared = ImagePipeline()

    private let session: URLSession
    // `NSCache` locks itself, so a view can read it while it draws.
    private nonisolated(unsafe) let memory = NSCache<NSString, CGImageBox>()
    /// The size each address was last decoded at.
    private nonisolated(unsafe) let sizes = NSCache<NSString, NSNumber>()
    private var inFlight: [String: Task<CGImage?, Never>] = [:]

    init() {
        let configuration = URLSessionConfiguration.default
        configuration.urlCache = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 512 * 1024 * 1024,
                                          directory: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)
                                              .first?.appending(path: "Images"))
        configuration.requestCachePolicy = .returnCacheDataElseLoad
        configuration.httpMaximumConnectionsPerHost = 6
        session = URLSession(configuration: configuration)
        // Twice this in practice: the system keeps its own copy of a picture it draws for as long as this one lives.
        memory.totalCostLimit = 48 * 1024 * 1024
    }

    /// The image, if it's already decoded at this size.
    nonisolated func decoded(_ url: URL, maxPixelSize: Int) -> CGImage? {
        memory.object(forKey: Self.key(url, maxPixelSize) as NSString)?.image
    }

    /// The image at whatever size it was last decoded, to show while the right one loads.
    nonisolated func decoded(_ url: URL) -> CGImage? {
        sizes.object(forKey: Self.address(url) as NSString).flatMap { decoded(url, maxPixelSize: $0.intValue) }
    }

    func image(for url: URL, maxPixelSize: Int) async -> CGImage? {
        let key = Self.key(url, maxPixelSize)
        if let cached = memory.object(forKey: key as NSString) { return cached.image }
        if let task = inFlight[key] { return await task.value }
        let task = Task<CGImage?, Never>.detached(priority: Task.currentPriority) { [session] in
            guard let (data, response) = try? await session.data(from: url),
                  (response as? HTTPURLResponse).map({ (200..<300).contains($0.statusCode) }) ?? true
            else { return nil }
            return Self.decode(data, maxPixelSize: maxPixelSize)
        }
        inFlight[key] = task
        let image = await task.value
        inFlight[key] = nil
        if let image {
            memory.setObject(CGImageBox(image), forKey: key as NSString, cost: image.bytesPerRow * image.height)
            sizes.setObject(maxPixelSize as NSNumber, forKey: Self.address(url) as NSString)
        }
        return image
    }

    /// Forgets every picture, on the device too, when someone signs out.
    func clear() {
        session.configuration.urlCache?.removeAllCachedResponses()
        memory.removeAllObjects()
        sizes.removeAllObjects()
    }

    func data(for url: URL) async throws -> Data {
        let (data, _) = try await session.data(from: url)
        return data
    }

    /// The address without its query, which signed addresses change.
    private static func address(_ url: URL) -> String { String(url.absoluteString.prefix { $0 != "?" }) }

    private static func key(_ url: URL, _ maxPixelSize: Int) -> String { "\(address(url))#\(maxPixelSize)" }

    nonisolated static func decode(_ data: Data, maxPixelSize: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixelSize),
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}

final class CGImageBox: @unchecked Sendable {
    let image: CGImage
    init(_ image: CGImage) { self.image = image }
}

struct RemoteImage: View {
    let urls: [URL]
    var placeholder: URL?
    var contentMode: ContentMode = .fill
    var maxPixelSize: Int?

    @Environment(\.displayScale) private var displayScale
    @State private var image: CGImage?
    @State private var placeholderImage: CGImage?
    @State private var failed = false
    @State private var loaded: Request?

    private struct Request: Equatable {
        let urls: [URL]
        let pixels: Int
    }

    init(_ url: URL?, placeholder: URL? = nil, contentMode: ContentMode = .fill, maxPixelSize: Int? = nil) {
        urls = url.map { [$0] } ?? []
        self.placeholder = placeholder
        self.contentMode = contentMode
        self.maxPixelSize = maxPixelSize
    }

    init(urls: [URL], contentMode: ContentMode = .fill, maxPixelSize: Int? = nil) {
        self.urls = urls
        self.contentMode = contentMode
        self.maxPixelSize = maxPixelSize
    }

    var body: some View {
        GeometryReader { proxy in
            let pixels = pixels(for: proxy.size)
            ZStack {
                Rectangle().fill(.fill.tertiary)
                if let image = image ?? decoded(pixels) ?? standIn {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                        .frame(width: proxy.size.width, height: proxy.size.height)
                        .transition(.opacity)
                } else if let placeholderImage {
                    Image(decorative: placeholderImage, scale: 1)
                        .resizable()
                        .aspectRatio(contentMode: contentMode)
                        .frame(width: proxy.size.width, height: proxy.size.height)
                        .blur(radius: 8)
                } else if failed || urls.isEmpty {
                    Image(icon: "image")
                        .font(.allo(.title3))
                        .foregroundStyle(.secondary)
                }
            }
            .clipped()
            .task(id: Request(urls: urls, pixels: pixels)) { await load(pixels: pixels) }
        }
    }

    private func pixels(for size: CGSize) -> Int {
        if let maxPixelSize { return max(maxPixelSize, 64) }
        let exact = max(size.width, size.height) * displayScale
        return max(Int((exact / 256).rounded(.up)) * 256, 64)
    }

    /// An image seen before, such as on scrolling back to a card, so it's there from the first frame.
    private func decoded(_ pixels: Int) -> CGImage? {
        urls.first.flatMap { ImagePipeline.shared.decoded($0, maxPixelSize: pixels) }
    }

    /// The same picture at another size, such as a tile's when its card opens.
    private var standIn: CGImage? { urls.lazy.compactMap { ImagePipeline.shared.decoded($0) }.first }

    private func load(pixels: Int) async {
        if let loaded, image != nil, loaded.urls == urls {
            guard pixels > loaded.pixels else { return }
            try? await Task.sleep(for: .milliseconds(250))
            if Task.isCancelled { return }
        }
        failed = false
        if let ready = decoded(pixels) {
            image = ready
            loaded = Request(urls: urls, pixels: pixels)
            return
        }
        // Beside the image, not before it: waiting for the placeholder cost each image a round trip.
        let blurred = Task {
            guard let placeholder, image == nil else { return }
            let small = await ImagePipeline.shared.image(for: placeholder, maxPixelSize: 64)
            if !Task.isCancelled, image == nil { placeholderImage = small }
        }
        defer { blurred.cancel() }
        for url in urls {
            if let decoded = await ImagePipeline.shared.image(for: url, maxPixelSize: pixels) {
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: 0.15)) { image = decoded }
                loaded = Request(urls: urls, pixels: pixels)
                return
            }
            if Task.isCancelled { return }
        }
        failed = true
    }
}
