import XCTest
import Foundation
import GameCore

private actor ManifestMockTransport: AssetHTTPTransport {
    private(set) var requests: [AssetHTTPRequest] = []
    private let handler: @Sendable (AssetHTTPRequest) throws -> AssetHTTPResponse

    init(handler: @escaping @Sendable (AssetHTTPRequest) throws -> AssetHTTPResponse) {
        self.handler = handler
    }

    func events(for request: AssetHTTPRequest) async throws -> AsyncThrowingStream<AssetHTTPEvent, Error> {
        requests.append(request)
        let response = try handler(request)
        return AsyncThrowingStream { continuation in
            continuation.yield(.response(statusCode: response.statusCode, headers: response.headers))
            if !response.body.isEmpty {
                continuation.yield(.data(response.body))
            }
            continuation.finish()
        }
    }

    func recordedRequests() -> [AssetHTTPRequest] {
        requests
    }
}

final class AssetManifestServiceTests: XCTestCase {
    private let partText = "=equip\naudio.json\t3\tFP1\n"
    private let sharedText = "equip/audio.json\n"

    private func makeTempDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("tkf-manifest-service-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func makeManifestData(integrity: String? = nil) throws -> Data {
        let partHash = integrity ?? AssetChecksum.sha256Hex(of: Data(partText.utf8))
        let sharedHash = AssetChecksum.sha256Hex(of: Data(sharedText.utf8))
        let json = """
        {"v":1,"id":"root1","parts":{"equip":["part.txt",1,3]},"sets":{"common":{"parts":["equip"],"shared":"shared.txt"}},"integrity":{"part.txt":"\(partHash)","shared.txt":"\(sharedHash)"}}
        """
        return Data(json.utf8)
    }

    func testRootUsesCacheWhenOffline() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let manifestData = try makeManifestData()
        let base = try XCTUnwrap(URL(string: "https://primary.example/assets/"))

        let online = ManifestMockTransport { _ in
            AssetHTTPResponse(statusCode: 200, headers: [:], body: manifestData)
        }
        let service = AssetManifestService(assetsBaseURL: base, transport: online, cache: cache)
        let manifest = try await service.loadRoot()
        XCTAssertEqual(manifest.id, "root1")

        let offline = ManifestMockTransport { _ in
            throw URLError(.notConnectedToInternet)
        }
        let cachedService = AssetManifestService(assetsBaseURL: base, transport: offline, cache: cache)
        let cached = try await cachedService.loadRoot()
        XCTAssertEqual(cached.id, "root1")
        let count = await offline.recordedRequests().count
        XCTAssertEqual(count, 1)
    }

    func testPartChecksumValidatedAndCached() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let base = try XCTUnwrap(URL(string: "https://primary.example/assets/"))
        let manifest = try AssetManifestParser.parse(try makeManifestData())
        let partBody = self.partText
        let transport = ManifestMockTransport { _ in
            AssetHTTPResponse(statusCode: 200, headers: [:], body: Data(partBody.utf8))
        }
        let service = AssetManifestService(assetsBaseURL: base, transport: transport, cache: cache)
        let entries = try await service.loadPart(file: "part.txt", manifest: manifest)
        XCTAssertEqual(entries["equip/audio.json"], AssetEntry(size: 3, fingerprint: "FP1", kind: ""))

        let second = try await service.loadPart(file: "part.txt", manifest: manifest)
        XCTAssertEqual(second, entries)
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.count, 1)
        XCTAssertTrue(requests[0].url.absoluteString.hasSuffix("/assets/cache/part.txt"))
    }

    func testPartChecksumMismatchFails() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let base = try XCTUnwrap(URL(string: "https://primary.example/assets/"))
        let manifest = try AssetManifestParser.parse(try makeManifestData(integrity: String(repeating: "0", count: 64)))
        let partBody = self.partText
        let transport = ManifestMockTransport { _ in
            AssetHTTPResponse(statusCode: 200, headers: [:], body: Data(partBody.utf8))
        }
        let service = AssetManifestService(
            assetsBaseURL: base,
            transport: transport,
            cache: cache,
            maxAttemptsPerSource: 1
        )
        do {
            _ = try await service.loadPart(file: "part.txt", manifest: manifest)
            XCTFail("Expected checksum mismatch")
        } catch let error as AssetError {
            XCTAssertEqual(error, .checksumMismatch(file: "part.txt"))
        }
    }

    func testSharedListValidated() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = AssetCacheStore(rootURL: root)
        let base = try XCTUnwrap(URL(string: "https://primary.example/assets/"))
        let manifest = try AssetManifestParser.parse(try makeManifestData())
        let sharedBody = self.sharedText
        let transport = ManifestMockTransport { _ in
            AssetHTTPResponse(statusCode: 200, headers: [:], body: Data(sharedBody.utf8))
        }
        let service = AssetManifestService(assetsBaseURL: base, transport: transport, cache: cache)
        let paths = try await service.loadSharedList(file: "shared.txt", manifest: manifest)
        XCTAssertEqual(paths, ["equip/audio.json"])
    }
}
