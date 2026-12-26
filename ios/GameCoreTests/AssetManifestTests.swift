import XCTest
@testable import GameCore

final class AssetManifestTests: XCTestCase {
    func testSHA256KnownVector() {
        XCTAssertEqual(AssetHashing.sha256Hex(Data("abc".utf8)),
                       "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testParsePartSupportsDirectoriesCountsKindsAndDeduplicates() throws {
        let text = """
        =music
        index.json\t12\tabc123
        track.ogg\t34\tdef456\tf
        =maps/customs
        map.bin\t100\tghi789\td

        """
        let rows = try AssetManifestParser.parsePart(text)
        XCTAssertEqual(rows["music/index.json"]?.size, 12)
        XCTAssertEqual(rows["music/index.json"]?.fingerprint, "abc123")
        XCTAssertNil(rows["music/index.json"]?.kind)
        XCTAssertEqual(rows["music/track.ogg"]?.kind, "f")
        XCTAssertEqual(rows["maps/customs/map.bin"]?.size, 100)
        XCTAssertEqual(rows["maps/customs/map.bin"]?.kind, "d")
        XCTAssertEqual(AssetManifestParser.partName(forPath: "maps/customs/a/b.bin"), "maps/customs")
        XCTAssertEqual(AssetManifestParser.partName(forPath: "maps/woods/a.bin"), "maps/woods")
        XCTAssertEqual(AssetManifestParser.partName(forPath: "music/index.json"), "music")
    }

    func testParsePartRejectsMalformedRowsAndTraversal() {
        XCTAssertThrowsError(try AssetManifestParser.parsePart("=music\na.json\tnot-a-number\tfp\n"))
        XCTAssertThrowsError(try AssetManifestParser.parsePart("=../evil\na.json\t1\tfp\n"))
        XCTAssertThrowsError(try AssetManifestParser.parsePart("/absolute/a.json\t1\tfp\n"))
        XCTAssertThrowsError(try AssetManifestParser.parsePart("=music\n"))
    }

    func testParseRootValidatesIntegrityReferences() throws {
        let partText = "=music\na.bin\t5\tfp1\n"
        let sharedText = "music/a.bin\n"
        let partHash = AssetHashing.sha256Hex(Data(partText.utf8))
        let sharedHash = AssetHashing.sha256Hex(Data(sharedText.utf8))
        let shellHash = AssetHashing.sha256Hex(Data("shell".utf8))
        let json = try makeRootManifestJSON(
            parts: ["music": ["music.txt", 1, 5]],
            sets: ["common": makeSetJSON(title: "Common", parts: ["music"], shared: "shared.txt")],
            integrity: ["music.txt": partHash, "shared.txt": sharedHash, "shell.txt": shellHash],
            shell: "shell.txt"
        )
        let manifest = try AssetManifestParser.parseRoot(json)
        XCTAssertEqual(manifest.version, 1)
        XCTAssertEqual(manifest.id, "test-manifest")
        XCTAssertEqual(manifest.shell, "shell.txt")
        XCTAssertEqual(manifest.parts["music"]?.file, "music.txt")
        XCTAssertEqual(manifest.parts["music"]?.fileCount, 1)
        XCTAssertEqual(manifest.parts["music"]?.totalBytes, 5)
        XCTAssertEqual(manifest.sets["common"]?.shared, "shared.txt")
    }

    func testParseRootRejectsMissingIntegrityAndUnknownSetPart() throws {
        let json = try makeRootManifestJSON(
            parts: ["music": ["music.txt", 1, 5]],
            sets: ["common": makeSetJSON(parts: ["music"])],
            integrity: [:]
        )
        XCTAssertThrowsError(try AssetManifestParser.parseRoot(json))

        let validHash = String(repeating: "a", count: 64)
        let unknownSet = try makeRootManifestJSON(
            parts: ["music": ["music.txt", 1, 5]],
            sets: ["common": makeSetJSON(parts: ["missing"])],
            integrity: ["music.txt": validHash]
        )
        XCTAssertThrowsError(try AssetManifestParser.parseRoot(unknownSet))
    }

    func testParseSharedPathsRejectsBadLines() throws {
        let paths = try AssetManifestParser.parseSharedPaths("music/a.bin\nmaps/customs/b.bin\nmusic/a.bin\n")
        XCTAssertEqual(paths, ["music/a.bin", "maps/customs/b.bin"])
        XCTAssertThrowsError(try AssetManifestParser.parseSharedPaths("../evil.bin\n"))
        XCTAssertThrowsError(try AssetManifestParser.parseSharedPaths("music/a.bin\t1\tfp\n"))
    }

    func testDeviceKindFilteringMatchesWebContract() {
        XCTAssertTrue(AssetLibrary.shouldInclude(kind: nil, phone: true))
        XCTAssertTrue(AssetLibrary.shouldInclude(kind: nil, phone: false))
        XCTAssertTrue(AssetLibrary.shouldInclude(kind: "p", phone: true))
        XCTAssertFalse(AssetLibrary.shouldInclude(kind: "d", phone: true))
        XCTAssertFalse(AssetLibrary.shouldInclude(kind: "f", phone: true))
        XCTAssertFalse(AssetLibrary.shouldInclude(kind: "p", phone: false))
        XCTAssertTrue(AssetLibrary.shouldInclude(kind: "d", phone: false))
        XCTAssertFalse(AssetLibrary.shouldInclude(kind: "f", phone: false))
    }
}
