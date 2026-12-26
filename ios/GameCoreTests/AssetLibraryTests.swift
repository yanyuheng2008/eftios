import XCTest
@testable import GameCore

final class AssetLibraryTests: XCTestCase {
    private let baseURL = URL(string: "https://example.test/assets/")!
    private let partText = "=music\nindex.json\t5\tfp1\n"
    private let sharedText = "music/index.json\n"

    private func makeManifestData(partText: String = "=music\nindex.json\t5\tfp1\n",
                                  sharedText: String? = nil,
                                  partHash: String? = nil,
                                  sharedHash: String? = nil) throws -> Data {
        let parsed = try AssetManifestParser.parsePart(partText)
        let totalBytes = parsed.values.reduce(Int64(0)) { $0 + $1.size }
        let partHashValue = partHash ?? AssetHashing.sha256Hex(Data(partText.utf8))
        var integrity = ["part1.txt": partHashValue]
        var set: [String: Any] = makeSetJSON(title: "Music", parts: ["music"])
        if let sharedText = sharedText {
            integrity["shared.txt"] = sharedHash ?? AssetHashing.sha256Hex(Data(sharedText.utf8))
            set = makeSetJSON(title: "Music", parts: ["music"], shared: "shared.txt")
        }
        return try makeRootManifestJSON(
            parts: ["music": ["part1.txt", parsed.count, Int(totalBytes)]],
            sets: ["music": set],
            integrity: integrity
        )
    }

    private func makeLibrary(http: MockHTTPClient, fileDownloader: MockAssetFileDownloader,
                             cache: AssetCacheStore, maxAttempts: Int = 3) -> AssetLibrary {
        AssetLibrary(assetsBaseURL: baseURL, http: http, fileDownloader: fileDownloader,
                     cache: cache, maxAttempts: maxAttempts, retryDelayNanoseconds: 0)
    }

    func testRefreshManifestUsesGateCookieCachesTextAndParses() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let manifestData = try makeManifestData()
        let http = MockHTTPClient { request in
            XCTAssertEqual(request.url.path, "/assets/manifest.json")
            XCTAssertEqual(request.headers["Cookie"], "sdc_gate=gate123")
            return HTTPResponse(statusCode: 200, headers: ["Content-Type": "application/json"], body: manifestData)
        }
        let library = makeLibrary(http: http, fileDownloader: MockAssetFileDownloader(),
                                  cache: AssetCacheStore(rootURL: dir))
        let manifest = try await library.refreshManifest(gateCookie: "gate123")
        XCTAssertEqual(manifest.sets["music"]?.parts, ["music"])
        XCTAssertEqual(library.cache.loadRootManifestText(), String(data: manifestData, encoding: .utf8))
        XCTAssertEqual(try library.cachedManifest(), manifest)
    }

    func testRefreshManifestMapsHTML401ToGateRequired() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 401, headers: ["Content-Type": "text/html"], body: Data("<html></html>".utf8))
        }
        let library = makeLibrary(http: http, fileDownloader: MockAssetFileDownloader(),
                                  cache: AssetCacheStore(rootURL: dir))
        do {
            _ = try await library.refreshManifest(gateCookie: nil)
            XCTFail("Expected gateRequired")
        } catch let error as AssetError {
            XCTAssertEqual(error, .gateRequired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testLoadPartValidatesHashCachesAndReusesCachedPart() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let manifestData = try makeManifestData()
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { request in
            XCTAssertEqual(request.url.path, "/assets/cache/part1.txt")
            XCTAssertEqual(request.headers["Cookie"], "sdc_gate=gate123")
            return HTTPResponse(statusCode: 200, body: Data(self.partText.utf8))
        }
        let library = makeLibrary(http: http, fileDownloader: MockAssetFileDownloader(),
                                  cache: AssetCacheStore(rootURL: dir))
        let first = try await library.loadPart(name: "music", manifest: manifest, gateCookie: "gate123")
        XCTAssertEqual(first["music/index.json"]?.size, 5)
        XCTAssertEqual(http.requests.count, 1)
        let second = try await library.loadPart(name: "music", manifest: manifest, gateCookie: "gate123")
        XCTAssertEqual(second, first)
        XCTAssertEqual(http.requests.count, 1)
    }

    func testLoadPartRejectsHashMismatchAndDoesNotCache() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let manifestData = try makeManifestData(partHash: String(repeating: "a", count: 64))
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { _ in
            HTTPResponse(statusCode: 200, body: Data(self.partText.utf8))
        }
        let library = makeLibrary(http: http, fileDownloader: MockAssetFileDownloader(),
                                  cache: AssetCacheStore(rootURL: dir))
        do {
            _ = try await library.loadPart(name: "music", manifest: manifest, gateCookie: "gate")
            XCTFail("Expected hashMismatch")
        } catch let error as AssetError {
            XCTAssertEqual(error, .hashMismatch(file: "part1.txt"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertNil(library.cache.loadPartText(file: "part1.txt"))
    }

    func testResolveSetMergesSharedListFiltersDeviceKindsAndDeduplicates() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let part = """
        =music
        index.json\t5\tfp1
        desktop.bin\t3\tfp2\td
        phone.astc\t4\tfp3\tp
        fallback.ogg\t2\tfp4\tf

        """
        let shared = "music/index.json\nmusic/phone.astc\n"
        let manifestData = try makeManifestData(partText: part, sharedText: shared)
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { request in
            switch request.url.path {
            case "/assets/cache/part1.txt":
                return HTTPResponse(statusCode: 200, body: Data(part.utf8))
            case "/assets/cache/shared.txt":
                return HTTPResponse(statusCode: 200, body: Data(shared.utf8))
            default:
                return HTTPResponse(statusCode: 404)
            }
        }
        let library = makeLibrary(http: http, fileDownloader: MockAssetFileDownloader(),
                                  cache: AssetCacheStore(rootURL: dir))
        let phoneFiles = try await library.resolveSet(name: "music", manifest: manifest,
                                                     gateCookie: "gate", phone: true)
        XCTAssertEqual(phoneFiles.map(\.path), ["music/index.json", "music/phone.astc"])

        let desktopFiles = try await library.resolveSet(name: "music", manifest: manifest,
                                                        gateCookie: "gate", phone: false)
        XCTAssertEqual(desktopFiles.map(\.path), ["music/desktop.bin", "music/index.json"])
    }

    func testDownloadSetDownloadsMissingAndSkipsCachedOnSecondRun() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let manifestData = try makeManifestData()
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { request in
            if request.url.path == "/assets/cache/part1.txt" {
                return HTTPResponse(statusCode: 200, body: Data(self.partText.utf8))
            }
            return HTTPResponse(statusCode: 404)
        }
        let fileDownloader = MockAssetFileDownloader()
        fileDownloader.payloads["/assets/music/index.json"] = Data("hello".utf8)
        let cache = AssetCacheStore(rootURL: dir)
        let library = makeLibrary(http: http, fileDownloader: fileDownloader, cache: cache)

        var progressEvents: [AssetDownloadProgress] = []
        let first = try await library.downloadSet(name: "music", manifest: manifest,
                                                  gateCookie: "gate", phone: true) { event in
            progressEvents.append(event)
        }
        XCTAssertEqual(first, AssetDownloadSummary(totalFiles: 1, downloadedFiles: 1, skippedFiles: 0,
                                                   totalBytes: 5, downloadedBytes: 5))
        XCTAssertEqual(fileDownloader.requests.count, 1)
        XCTAssertEqual(fileDownloader.requests.first?.headers["Cookie"], "sdc_gate=gate")
        XCTAssertEqual(cache.cachedData(path: "music/index.json",
                                        entry: AssetEntry(path: "music/index.json", size: 5, fingerprint: "fp1")),
                       Data("hello".utf8))
        XCTAssertFalse(progressEvents.isEmpty)
        XCTAssertEqual(progressEvents.last?.completedFiles, 1)

        let second = try await library.downloadSet(name: "music", manifest: manifest,
                                                   gateCookie: "gate", phone: true)
        XCTAssertEqual(second, AssetDownloadSummary(totalFiles: 1, downloadedFiles: 0, skippedFiles: 1,
                                                    totalBytes: 5, downloadedBytes: 0))
        XCTAssertEqual(fileDownloader.requests.count, 1)
    }

    func testDownloadSetResumesPartialFileWithRangeRequest() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let payload = Data("0123456789".utf8)
        let part = "=music\nindex.json\t10\tfp1\n"
        let manifestData = try makeRootManifestJSON(
            parts: ["music": ["part1.txt", 1, 10]],
            sets: ["music": makeSetJSON(title: "Music", parts: ["music"])],
            integrity: ["part1.txt": AssetHashing.sha256Hex(Data(part.utf8))]
        )
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { request in
            if request.url.path == "/assets/cache/part1.txt" {
                return HTTPResponse(statusCode: 200, body: Data(part.utf8))
            }
            return HTTPResponse(statusCode: 404)
        }
        let fileDownloader = MockAssetFileDownloader()
        fileDownloader.payloads["/assets/music/index.json"] = payload
        fileDownloader.interruptOnceAt["/assets/music/index.json"] = 4
        let cache = AssetCacheStore(rootURL: dir)
        let library = makeLibrary(http: http, fileDownloader: fileDownloader,
                                  cache: cache, maxAttempts: 2)

        let summary = try await library.downloadSet(name: "music", manifest: manifest,
                                                    gateCookie: "gate", phone: true)
        XCTAssertEqual(summary.downloadedFiles, 1)
        XCTAssertEqual(fileDownloader.requests.count, 2)
        XCTAssertEqual(fileDownloader.resumeFroms, [0, 4])
        XCTAssertEqual(fileDownloader.requests.last?.headers["Range"], "bytes=4-")
        let entry = AssetEntry(path: "music/index.json", size: 10, fingerprint: "fp1")
        XCTAssertEqual(cache.cachedData(path: entry.path, entry: entry), payload)
        let partial = cache.partialURL(for: entry.path, fingerprint: entry.fingerprint)
        XCTAssertFalse(FileManager.default.fileExists(atPath: partial.path))
    }

    func testDownloadSetHandlesServerIgnoringRangeByRestartingFromZero() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let payload = Data("abcdefghij".utf8)
        let part = "=music\nindex.json\t10\tfp1\n"
        let manifestData = try makeRootManifestJSON(
            parts: ["music": ["part1.txt", 1, 10]],
            sets: ["music": makeSetJSON(parts: ["music"])],
            integrity: ["part1.txt": AssetHashing.sha256Hex(Data(part.utf8))]
        )
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { request in
            if request.url.path == "/assets/cache/part1.txt" {
                return HTTPResponse(statusCode: 200, body: Data(part.utf8))
            }
            return HTTPResponse(statusCode: 404)
        }
        let fileDownloader = MockAssetFileDownloader()
        fileDownloader.payloads["/assets/music/index.json"] = payload
        fileDownloader.interruptOnceAt["/assets/music/index.json"] = 3
        fileDownloader.ignoreRange = true
        let cache = AssetCacheStore(rootURL: dir)
        let library = makeLibrary(http: http, fileDownloader: fileDownloader,
                                  cache: cache, maxAttempts: 2)
        let summary = try await library.downloadSet(name: "music", manifest: manifest,
                                                    gateCookie: "gate", phone: true)
        XCTAssertEqual(summary.downloadedFiles, 1)
        let entry = AssetEntry(path: "music/index.json", size: 10, fingerprint: "fp1")
        XCTAssertEqual(cache.cachedData(path: entry.path, entry: entry), payload)
    }

    func testDownloadSetReportsGateRequiredWithoutRetry() async throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let manifestData = try makeManifestData()
        let manifest = try AssetManifestParser.parseRoot(manifestData)
        let http = MockHTTPClient { request in
            if request.url.path == "/assets/cache/part1.txt" {
                return HTTPResponse(statusCode: 200, body: Data(self.partText.utf8))
            }
            return HTTPResponse(statusCode: 404)
        }
        let fileDownloader = MockAssetFileDownloader()
        fileDownloader.forcedStatus = 401
        let library = AssetLibrary(assetsBaseURL: baseURL, http: http,
                                   fileDownloader: fileDownloader,
                                   cache: AssetCacheStore(rootURL: dir),
                                   maxAttempts: 3, retryDelayNanoseconds: 0)
        do {
            _ = try await library.downloadSet(name: "music", manifest: manifest,
                                              gateCookie: "gate", phone: true)
            XCTFail("Expected gateRequired")
        } catch let error as AssetError {
            XCTAssertEqual(error, .gateRequired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertEqual(fileDownloader.requests.count, 1)
    }
}
