import Foundation
import XCTest
@testable import GameCore

func makeTempDirectory(_ name: String = "tkf-assets") throws -> URL {
    let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("\(name)-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

func makeRootManifestJSON(parts: [String: [Any]],
                          sets: [String: [String: Any]],
                          integrity: [String: String],
                          shell: String? = nil) throws -> Data {
    var root: [String: Any] = [
        "v": 1,
        "id": "test-manifest",
        "parts": parts,
        "sets": sets,
        "integrity": integrity
    ]
    if let shell = shell {
        root["shell"] = shell
    }
    return try JSONSerialization.data(withJSONObject: root, options: [.sortedKeys])
}

func makeSetJSON(title: String? = nil, parts: [String], shared: String? = nil) -> [String: Any] {
    var value: [String: Any] = ["parts": parts]
    if let title = title { value["title"] = title }
    if let shared = shared { value["shared"] = shared }
    return value
}

final class MockAssetFileDownloader: AssetFileDownloader {
    var payloads: [String: Data] = [:]
    var interruptOnceAt: [String: Int] = [:]
    var ignoreRange = false
    var forcedStatus: Int?
    var requests: [HTTPRequest] = []
    var resumeFroms: [Int64] = []

    func download(_ request: HTTPRequest, to destination: URL, resumeFrom: Int64,
                  progress: @escaping (Int64) -> Void) async throws -> HTTPDownloadResult {
        requests.append(request)
        resumeFroms.append(resumeFrom)
        if let forcedStatus = forcedStatus {
            return HTTPDownloadResult(statusCode: forcedStatus, bytesWritten: 0)
        }
        let key = request.url.path
        guard let payload = payloads[key] else {
            throw AssetError.http(status: 404, message: nil)
        }
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)

        let isResume = !ignoreRange && resumeFrom > 0
        let start = isResume ? Int(resumeFrom) : 0
        if start > payload.count {
            throw AssetError.http(status: 416, message: nil)
        }

        if let cut = interruptOnceAt[key] {
            interruptOnceAt.removeValue(forKey: key)
            let prefix = payload.prefix(min(cut, payload.count))
            try Data(prefix).write(to: destination, options: .atomic)
            progress(Int64(prefix.count))
            throw AssetError.network("simulated drop")
        }

        if isResume, FileManager.default.fileExists(atPath: destination.path) {
            let handle = try FileHandle(forWritingTo: destination)
            defer { try? handle.close() }
            let existing = Int64(try handle.seekToEnd())
            let remaining = payload.subdata(in: start..<payload.count)
            try handle.write(contentsOf: remaining)
            let total = existing + Int64(remaining.count)
            progress(total)
            return HTTPDownloadResult(statusCode: 206, bytesWritten: total)
        }

        try payload.write(to: destination, options: .atomic)
        progress(Int64(payload.count))
        return HTTPDownloadResult(statusCode: 200, bytesWritten: Int64(payload.count))
    }
}
