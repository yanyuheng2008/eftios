import XCTest
import Foundation
import GameCore

final class AssetCacheStoreTests: XCTestCase {
    private func makeTempDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("tkf-asset-cache-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func testStoreReadAndPersistAcrossInstances() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let entry = AssetEntry(size: 4, fingerprint: "FP1")
        let data = Data("abcd".utf8)

        let store = AssetCacheStore(rootURL: root)
        try await store.storeData(data, for: "items/a.bin", entry: entry)
        let readBack = try await store.readData(path: "items/a.bin", expected: entry)
        XCTAssertEqual(readBack, data)

        let reopened = AssetCacheStore(rootURL: root)
        let reopenedRead = try await reopened.readData(path: "items/a.bin", expected: entry)
        XCTAssertEqual(reopenedRead, data)
        let wrongFingerprint = try await reopened.readData(
            path: "items/a.bin",
            expected: AssetEntry(size: 4, fingerprint: "FP2")
        )
        XCTAssertNil(wrongFingerprint)
        let wrongSize = try await reopened.readData(
            path: "items/a.bin",
            expected: AssetEntry(size: 5, fingerprint: "FP1")
        )
        XCTAssertNil(wrongSize)
    }

    func testInvalidPathAndSizeMismatchRejected() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = AssetCacheStore(rootURL: root)

        do {
            try await store.storeData(
                Data("ab".utf8),
                for: "items/a.bin",
                entry: AssetEntry(size: 3, fingerprint: "FP")
            )
            XCTFail("Expected size mismatch")
        } catch let error as AssetError {
            XCTAssertEqual(error, .sizeMismatch(path: "items/a.bin", expected: 3, actual: 2))
        }
        do {
            try await store.storeData(
                Data("a".utf8),
                for: "../escape.bin",
                entry: AssetEntry(size: 1, fingerprint: "FP")
            )
            XCTFail("Expected invalid path")
        } catch let error as AssetError {
            XCTAssertEqual(error, .invalidPath("../escape.bin"))
        }
    }

    func testPartialFileOperations() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = AssetCacheStore(rootURL: root)
        let partial = try await store.partialFileURL(path: "maps/a.bin", fingerprint: "FP")
        let initialSize = await store.partialSize(at: partial)
        XCTAssertEqual(initialSize, 0)
        try await store.appendPartial(Data("abc".utf8), to: partial)
        let appendedSize = await store.partialSize(at: partial)
        XCTAssertEqual(appendedSize, 3)
        let partialData = try await store.readPartial(at: partial)
        XCTAssertEqual(partialData, Data("abc".utf8))
        try await store.truncatePartial(at: partial)
        let truncatedSize = await store.partialSize(at: partial)
        XCTAssertEqual(truncatedSize, 0)
        try await store.removePartial(at: partial)
        let removedSize = await store.partialSize(at: partial)
        XCTAssertEqual(removedSize, 0)
    }

    func testManifestTextCache() async throws {
        let root = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = AssetCacheStore(rootURL: root)
        let data = Data("{\"v\":1}".utf8)
        try await store.saveManifestText(data, key: "root")
        let loaded = try await store.loadManifestText(key: "root")
        XCTAssertEqual(loaded, data)
        let missing = try await store.loadManifestText(key: "part:x")
        XCTAssertNil(missing)
    }
}
