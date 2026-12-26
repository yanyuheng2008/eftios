import XCTest
import Foundation
import GameCore

private actor AssetMockTransport: AssetHTTPTransport {
    private(set) var requests: [AssetHTTPRequest] = []
    private let handler: @Sendable (AssetHTTPRequest) throws -> [AssetHTTPEvent]

    init(handler: @escaping @Sendable (AssetHTTPRequest) throws -> [AssetHTTPEvent]) {
        self.handler = handler
    }

    func events(for request: AssetHTTPRequest) async throws -> AsyncThrowingStream<AssetHTTPEvent, Error> {
        requests.append(request)
        let events = try handler(request)
        return AsyncThrowingStream { continuation in
            for event in events {
                continuation.yield(event)
            }
            continuation.finish()
        }
    }

    func recordedRequests() -> [AssetHTTPRequest] {
        requests
    }
}

final class AssetDownloaderTests: XCTestCase {
    private func makeTempDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("tkf-downloader-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func makeSources() throws -> [URL] {
        [try XCTUnwrap(URL(string: "https://primary.example/assets/"))]
    }

    func testResumesWithRangeAfterInterruptedAttempt() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let entry = AssetEntry(size: 6, fingerprint: "FP1")
        let transport = AssetMockTransport { request in
            if request.headers["Range"] == "bytes=3-" {
                return [
                    .response(statusCode: 206, headers: ["Content-Range": "bytes 3-5/6"]),
                    .data(Data("def".utf8))
                ]
            }
            return [
                .response(statusCode: 200, headers: [:]),
                .data(Data("abc".utf8))
            ]
        }
        let downloader = AssetDownloader(cache: cache, transport: transport, maxAttemptsPerSource: 2)
        let data = try await downloader.download(path: "items/a.bin", entry: entry, sources: try makeSources())
        XCTAssertEqual(data, Data("abcdef".utf8))
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.count, 2)
        XCTAssertNil(requests[0].headers["Range"])
        XCTAssertEqual(requests[1].headers["Range"], "bytes=3-")
        let cached = try await cache.readData(path: "items/a.bin", expected: entry)
        XCTAssertEqual(cached, data)
    }

    func testCacheHitAvoidsNetwork() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let entry = AssetEntry(size: 4, fingerprint: "FP1")
        try await cache.storeData(Data("data".utf8), for: "items/a.bin", entry: entry)
        let transport = AssetMockTransport { _ in
            [.response(statusCode: 500, headers: [:])]
        }
        let downloader = AssetDownloader(cache: cache, transport: transport, maxAttemptsPerSource: 1)
        let data = try await downloader.download(path: "items/a.bin", entry: entry, sources: try makeSources())
        XCTAssertEqual(data, Data("data".utf8))
        let count = await transport.recordedRequests().count
        XCTAssertEqual(count, 0)
    }

    func testServerIgnoringRangeRestartsFromZero() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let entry = AssetEntry(size: 6, fingerprint: "FP1")
        let partial = try await cache.partialFileURL(path: "items/a.bin", fingerprint: "FP1")
        try await cache.appendPartial(Data("abc".utf8), to: partial)
        let transport = AssetMockTransport { _ in
            [
                .response(statusCode: 200, headers: [:]),
                .data(Data("abcdef".utf8))
            ]
        }
        let downloader = AssetDownloader(cache: cache, transport: transport, maxAttemptsPerSource: 1)
        let data = try await downloader.download(path: "items/a.bin", entry: entry, sources: try makeSources())
        XCTAssertEqual(data, Data("abcdef".utf8))
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.first?.headers["Range"], "bytes=3-")
        let remaining = await cache.partialSize(at: partial)
        XCTAssertEqual(remaining, 0)
    }

    func testOversizedResponseFailsAndClearsPartial() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let entry = AssetEntry(size: 4, fingerprint: "FP1")
        let transport = AssetMockTransport { _ in
            [
                .response(statusCode: 200, headers: [:]),
                .data(Data("abcde".utf8))
            ]
        }
        let downloader = AssetDownloader(cache: cache, transport: transport, maxAttemptsPerSource: 1)
        do {
            _ = try await downloader.download(path: "items/a.bin", entry: entry, sources: try makeSources())
            XCTFail("Expected size mismatch")
        } catch let error as AssetError {
            XCTAssertEqual(error, .sizeMismatch(path: "items/a.bin", expected: 4, actual: 5))
        }
        let partial = try await cache.partialFileURL(path: "items/a.bin", fingerprint: "FP1")
        let remaining = await cache.partialSize(at: partial)
        XCTAssertEqual(remaining, 0)
    }

    func testMirrorFallbackAfterPrimaryFailure() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let entry = AssetEntry(size: 4, fingerprint: "FP1")
        let sources = [
            try XCTUnwrap(URL(string: "https://primary.example/assets/")),
            try XCTUnwrap(URL(string: "https://mirror.example/assets/"))
        ]
        let transport = AssetMockTransport { request in
            if request.url.host == "primary.example" {
                throw URLError(.cannotConnectToHost)
            }
            return [
                .response(statusCode: 200, headers: [:]),
                .data(Data("data".utf8))
            ]
        }
        let downloader = AssetDownloader(cache: cache, transport: transport, maxAttemptsPerSource: 2)
        let data = try await downloader.download(path: "items/a.bin", entry: entry, sources: sources)
        XCTAssertEqual(data, Data("data".utf8))
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.map(\.url.host), ["primary.example", "mirror.example"])
    }

    func testIncompleteResponseFailsAfterAttempts() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let entry = AssetEntry(size: 6, fingerprint: "FP1")
        let transport = AssetMockTransport { _ in
            [
                .response(statusCode: 200, headers: [:]),
                .data(Data("abc".utf8))
            ]
        }
        let downloader = AssetDownloader(cache: cache, transport: transport, maxAttemptsPerSource: 1)
        do {
            _ = try await downloader.download(path: "items/a.bin", entry: entry, sources: try makeSources())
            XCTFail("Expected incomplete error")
        } catch let error as AssetError {
            XCTAssertEqual(error, .incomplete(path: "items/a.bin", expected: 6, actual: 3))
        }
    }
}
