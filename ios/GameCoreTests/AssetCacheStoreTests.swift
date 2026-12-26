import XCTest
@testable import GameCore

final class AssetCacheStoreTests: XCTestCase {
    func testManifestPartTextAndAssetRoundTripPersistAcrossInstances() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = AssetCacheStore(rootURL: dir)
        try store.prepare()
        try store.saveRootManifestText("{\"v\":1}")
        XCTAssertEqual(store.loadRootManifestText(), "{\"v\":1}")
        try store.savePartText("=music\n", file: "part.txt")
        XCTAssertEqual(store.loadPartText(file: "part.txt"), "=music\n")

        let entry = AssetEntry(path: "music/a.bin", size: 5, fingerprint: "fp1")
        try store.storeData(path: entry.path, entry: entry, data: Data("hello".utf8))
        XCTAssertTrue(store.isCached(path: entry.path, entry: entry))
        XCTAssertEqual(store.cachedData(path: entry.path, entry: entry), Data("hello".utf8))
        XCTAssertFalse(store.isCached(path: entry.path,
                                      entry: AssetEntry(path: entry.path, size: 5, fingerprint: "fp2")))

        let reopened = AssetCacheStore(rootURL: dir)
        XCTAssertTrue(reopened.isCached(path: entry.path, entry: entry))
    }

    func testPartialCommitMovesFileAndUpdatesIndex() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = AssetCacheStore(rootURL: dir)
        try store.prepare()
        let entry = AssetEntry(path: "maps/customs/wall.bin", size: 4, fingerprint: "fp-part")
        let partial = store.partialURL(for: entry.path, fingerprint: entry.fingerprint)
        try store.prepareParentDirectory(for: partial)
        try Data("data".utf8).write(to: partial)
        XCTAssertFalse(store.isCached(path: entry.path, entry: entry))
        try store.commit(path: entry.path, entry: entry, from: partial)
        XCTAssertFalse(FileManager.default.fileExists(atPath: partial.path))
        XCTAssertTrue(store.isCached(path: entry.path, entry: entry))
        XCTAssertEqual(store.fileSize(at: store.contentURL(for: entry.path)), 4)
    }

    func testClearRemovesCachedFilesAndIndex() throws {
        let dir = try makeTempDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = AssetCacheStore(rootURL: dir)
        try store.prepare()
        let entry = AssetEntry(path: "music/a.bin", size: 1, fingerprint: "fp")
        try store.storeData(path: entry.path, entry: entry, data: Data([1]))
        try store.clear()
        XCTAssertFalse(store.isCached(path: entry.path, entry: entry))
        XCTAssertNil(store.loadRootManifestText())
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.contentURL(for: entry.path).path))
    }
}
