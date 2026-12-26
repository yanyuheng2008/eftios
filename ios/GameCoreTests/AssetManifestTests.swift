import XCTest
import Foundation
import GameCore

final class AssetManifestTests: XCTestCase {
    private let partText = "=equip\naudio.json\t1565\t9PfBVdz2\nmasks.png\t32320\trjyDJBS8\ttex\n"
    private let sharedText = "equip/audio.json\n"
    private let shellText = "index.html\t10\tshellfp\n"

    private func manifestData(
        v: Int = 1,
        includeIntegrity: Bool = true,
        rowLength: Int = 3,
        unknownSetPart: Bool = false,
        badFileName: Bool = false,
        badIntegrity: Bool = false
    ) throws -> Data {
        let partHash = badIntegrity ? String(repeating: "0", count: 64) : AssetChecksum.sha256Hex(of: Data(partText.utf8))
        let sharedHash = AssetChecksum.sha256Hex(of: Data(sharedText.utf8))
        let shellHash = AssetChecksum.sha256Hex(of: Data(shellText.utf8))
        let partFile = badFileName ? "../part.txt" : "part.txt"
        let row: Any = rowLength == 1
            ? ["part.txt"]
            : (rowLength == 2 ? ["part.txt", 2] : [partFile, 2, 33885])
        var integrity = ",\"integrity\":{\"part.txt\":\"\(partHash)\",\"shared.txt\":\"\(sharedHash)\",\"shell.txt\":\"\(shellHash)\"}"
        if !includeIntegrity {
            integrity = ""
        }
        let setPart = unknownSetPart ? "missing" : "equip"
        let rowJSON = try jsonString(row)
        let json = """
        {"v":\(v),"id":"root1","parts":{"equip":\(rowJSON)},"sets":{"common":{"title":"common","parts":["\(setPart)"],"shared":"shared.txt"}},"shell":"shell.txt","mirrors":["https://mirror.example/assets/"]\(integrity)}
        """
        return Data(json.utf8)
    }

    private func jsonString(_ value: Any) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: value, options: [])
        return String(decoding: data, as: UTF8.self)
    }

    func testParsesValidManifestAndPartAndSharedList() throws {
        let manifest = try AssetManifestParser.parse(try manifestData())
        XCTAssertEqual(manifest.id, "root1")
        XCTAssertEqual(manifest.parts["equip"]?.file, "part.txt")
        XCTAssertEqual(manifest.parts["equip"]?.count, 2)
        XCTAssertEqual(manifest.parts["equip"]?.bytes, 33885)
        XCTAssertEqual(manifest.sets["common"]?.parts, ["equip"])
        XCTAssertEqual(manifest.sets["common"]?.shared, "shared.txt")
        XCTAssertEqual(manifest.shell, "shell.txt")
        XCTAssertEqual(manifest.mirrors, ["https://mirror.example/assets/"])

        let entries = try AssetPartParser.parse(text: partText, file: "part.txt", manifest: manifest)
        XCTAssertEqual(entries.count, 2)
        XCTAssertEqual(entries["equip/audio.json"], AssetEntry(size: 1565, fingerprint: "9PfBVdz2", kind: ""))
        XCTAssertEqual(entries["equip/masks.png"], AssetEntry(size: 32320, fingerprint: "rjyDJBS8", kind: "tex"))

        let shared = try AssetSharedListParser.parse(text: sharedText, file: "shared.txt", manifest: manifest)
        XCTAssertEqual(shared, ["equip/audio.json"])
    }

    func testParsesOneElementPartRow() throws {
        let manifest = try AssetManifestParser.parse(try manifestData(rowLength: 1))
        let entries = try AssetPartParser.parse(text: partText, file: "part.txt", manifest: manifest)
        XCTAssertEqual(entries.count, 2)
    }

    func testRejectsInvalidRoots() {
        XCTAssertThrowsError(try AssetManifestParser.parse(try manifestData(v: 2))) { error in
            guard case .invalidManifest = error as? AssetError else {
                return XCTFail("Unexpected error: \(error)")
            }
        }
        XCTAssertThrowsError(try AssetManifestParser.parse(try manifestData(rowLength: 2)))
        XCTAssertThrowsError(try AssetManifestParser.parse(try manifestData(unknownSetPart: true)))
        XCTAssertThrowsError(try AssetManifestParser.parse(try manifestData(badFileName: true)))
    }

    func testMissingIntegrityWhenIntegrityObjectExistsRejects() throws {
        let json = """
        {"v":1,"id":"r","parts":{"equip":["part.txt",1,1]},"sets":{},"integrity":{}}
        """
        XCTAssertThrowsError(try AssetManifestParser.parse(Data(json.utf8))) { error in
            guard case .invalidManifest = error as? AssetError else {
                return XCTFail("Unexpected error: \(error)")
            }
        }
    }

    func testPartChecksumMismatchAndCountMismatch() throws {
        let manifest = try AssetManifestParser.parse(try manifestData(badIntegrity: true))
        XCTAssertThrowsError(try AssetPartParser.parse(text: partText, file: "part.txt", manifest: manifest)) { error in
            XCTAssertEqual(error as? AssetError, .checksumMismatch(file: "part.txt"))
        }

        let wrongCount = "=equip\naudio.json\t1\tfp\n"
        let row = AssetManifest.PartRow(file: "part.txt", count: 2, bytes: 1)
        let modified = AssetManifest(
            version: 1,
            id: "r",
            parts: ["equip": row],
            sets: [:],
            shell: nil,
            mirrors: [],
            integrity: nil,
            partial: false
        )
        XCTAssertThrowsError(try AssetPartParser.parse(text: wrongCount, file: "part.txt", manifest: modified)) { error in
            guard case .invalidPart(let file, _) = error as? AssetError else {
                return XCTFail("Unexpected error: \(error)")
            }
            XCTAssertEqual(file, "part.txt")
        }
    }

    func testPartRejectsMissingTrailingNewlineAndBadLine() throws {
        let manifest = try AssetManifestParser.parse(try manifestData(includeIntegrity: false))
        XCTAssertThrowsError(try AssetPartParser.parse(text: "=equip\naudio.json\t1\tfp", file: "part.txt", manifest: manifest))
        XCTAssertThrowsError(try AssetPartParser.parse(text: "not-start-with-equals\n", file: "part.txt", manifest: manifest))
    }

    func testSHA256KnownVector() {
        let hash = AssetChecksum.sha256Hex(of: Data("abc".utf8))
        XCTAssertEqual(hash, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testMirrorFiltering() throws {
        let assets = try XCTUnwrap(URL(string: "https://tkf.windyc.cymru/assets/"))
        let mirrors = AssetMirrorPolicy.validMirrorURLs(
            from: [
                "https://mirror.example/assets/",
                "https://mirror.example/assets/",
                "http://insecure.example/assets/",
                "https://user:pass@mirror.example/assets/",
                "https://mirror.example/assets/?x=1",
                "https://tkf.windyc.cymru/assets/",
                "https://mirror.example/assets"
            ],
            assetsBaseURL: assets
        )
        XCTAssertEqual(mirrors.map(\.absoluteString), ["https://mirror.example/assets/"])
    }

    func testAssetURLBuilder() throws {
        let base = try XCTUnwrap(URL(string: "https://tkf.windyc.cymru/assets/"))
        let url = try AssetURLBuilder.assetURL(assetsBaseURL: base, path: "maps/customs/a b.png", fingerprint: "FP1")
        XCTAssertEqual(url.path, "/assets/maps/customs/a b.png")
        let queryItems = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        XCTAssertEqual(queryItems?.first(where: { $0.name == "v" })?.value, "FP1")
        XCTAssertThrowsError(try AssetURLBuilder.assetURL(assetsBaseURL: base, path: "../secret", fingerprint: "FP"))
    }

    func testPartNameForMaps() {
        XCTAssertEqual(AssetPath.partName(for: "maps/customs/file.bin"), "maps/customs")
        XCTAssertEqual(AssetPath.partName(for: "maps_pc/woods/file.bin"), "maps_pc/woods")
        XCTAssertEqual(AssetPath.partName(for: "items/file.bin"), "items")
    }
}
