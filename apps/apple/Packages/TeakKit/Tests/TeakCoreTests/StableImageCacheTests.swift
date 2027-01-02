import Foundation
import Testing
@testable import TeakCore

private final class ImageServer: URLProtocol, @unchecked Sendable {
    static let asked = Counter()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        _ = Self.asked.next()
        let status = request.url!.path().hasSuffix("missing") ? 404 : 200
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                       headerFields: ["Cache-Control": "private, max-age=518400"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("image".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Suite(.english, .serialized) struct StableImageCacheTests {
    private static let suite = "StableImageCacheTests"

    private func cache() -> StableImageCache {
        UserDefaults().removePersistentDomain(forName: Self.suite)
        return cache(on: disk())
    }

    private func disk() -> URLCache {
        URLCache(memoryCapacity: 1_000_000, diskCapacity: 10_000_000, directory: Fixture.tempDirectory())
    }

    private func cache(on disk: URLCache) -> StableImageCache {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ImageServer.self]
        configuration.urlCache = nil
        return StableImageCache(disk: disk, session: URLSession(configuration: configuration), defaultsSuite: Self.suite)
    }

    private func link(_ path: String, _ day: Int) -> URL {
        URL(string: "https://files.example.test/\(path)?w=384&exp=\(day)&sig=\(day)abc")!
    }

    @Test func tomorrowsLinkUsesTheImageKeptToday() async throws {
        let cache = cache()
        let before = ImageServer.asked.next()
        #expect(try await cache.data(for: link("photo", 1)) == Data("image".utf8))
        #expect(try await cache.data(for: link("photo", 2)) == Data("image".utf8))
        #expect(ImageServer.asked.next() - before == 2, "one download between the two counts")
    }

    @Test func clearingForgetsTheImagesOnTheDevice() async throws {
        let cache = cache()
        let before = ImageServer.asked.next()
        _ = try await cache.data(for: link("photo", 1))
        cache.clear()
        _ = try await cache.data(for: link("photo", 1))
        #expect(ImageServer.asked.next() - before == 3)
    }

    @Test func anImageStoredLateIsStillForgotten() async throws {
        UserDefaults().removePersistentDomain(forName: Self.suite)
        let disk = disk()
        cache(on: disk).clear()
        let address = StableImageCache.stableAddress(link("photo", 1))
        let response = HTTPURLResponse(url: address, statusCode: 200, httpVersion: nil, headerFields: nil)!
        disk.storeCachedResponse(CachedURLResponse(response: response, data: Data("old".utf8)), for: URLRequest(url: address))
        // A cache of its own, as after a relaunch.
        #expect(try await cache(on: disk).data(for: link("photo", 1)) == Data("image".utf8))
    }

    @Test func imagesAreKeptAgainAfterClearing() async throws {
        let cache = cache()
        cache.clear()
        let before = ImageServer.asked.next()
        _ = try await cache.data(for: link("photo", 1))
        _ = try await cache.data(for: link("photo", 2))
        #expect(ImageServer.asked.next() - before == 2, "one download between the two counts")
    }

    @Test func aFailureIsNotKept() async throws {
        let cache = cache()
        let before = ImageServer.asked.next()
        for day in 1...2 {
            await #expect(throws: URLError.self) { try await cache.data(for: link("missing", day)) }
        }
        #expect(ImageServer.asked.next() - before == 3)
    }

    @Test func onlyASignatureIsLeftOut() {
        #expect(StableImageCache.stableAddress(link("photo", 1)).absoluteString == "https://files.example.test/photo?w=384")
        let plain = URL(string: "https://example.test/a.png?exp=1&size=2")!
        #expect(StableImageCache.stableAddress(plain) == plain)
    }
}
