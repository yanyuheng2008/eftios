import Foundation
import Compression

public struct ZipImportSummary: Equatable {
    public let assetFiles: Int
    public let partFiles: Int
    public let manifestFiles: Int
    public let skippedEntries: Int
    public let totalBytes: Int64

    public init(assetFiles: Int, partFiles: Int, manifestFiles: Int,
                skippedEntries: Int, totalBytes: Int64) {
        self.assetFiles = assetFiles
        self.partFiles = partFiles
        self.manifestFiles = manifestFiles
        self.skippedEntries = skippedEntries
        self.totalBytes = totalBytes
    }
}

public struct ZipImportProgress: Equatable {
    public let archiveIndex: Int
    public let archiveCount: Int
    public let archiveName: String
    public let currentEntry: String
    public let completedFiles: Int
    public let totalFiles: Int
    public let completedBytes: Int64
    public let totalBytes: Int64

    public init(archiveIndex: Int, archiveCount: Int, archiveName: String,
                currentEntry: String, completedFiles: Int, totalFiles: Int,
                completedBytes: Int64, totalBytes: Int64) {
        self.archiveIndex = archiveIndex
        self.archiveCount = archiveCount
        self.archiveName = archiveName
        self.currentEntry = currentEntry
        self.completedFiles = completedFiles
        self.totalFiles = totalFiles
        self.completedBytes = completedBytes
        self.totalBytes = totalBytes
    }

    public var archiveFraction: Double {
        if totalBytes > 0 {
            return min(1, max(0, Double(completedBytes) / Double(totalBytes)))
        }
        if totalFiles > 0 {
            return min(1, max(0, Double(completedFiles) / Double(totalFiles)))
        }
        return 0
    }

    public var overallFraction: Double {
        guard archiveCount > 0 else { return 0 }
        let base = Double(max(0, archiveIndex - 1)) / Double(archiveCount)
        return min(1, max(0, base + archiveFraction / Double(archiveCount)))
    }
}

public enum ZipImportError: Error, Equatable, LocalizedError {
    case invalidArchive(String)
    case unsupported(String)
    case corruptEntry(String)
    case invalidPath(String)

    public var errorDescription: String? {
        switch self {
        case .invalidArchive(let message):
            return "ZIP 资源包无效：\(message)"
        case .unsupported(let message):
            return "ZIP 资源包不支持：\(message)"
        case .corruptEntry(let message):
            return "ZIP 条目损坏：\(message)"
        case .invalidPath(let path):
            return "ZIP 条目路径无效：\(path)"
        }
    }
}

public final class ZipResourceImporter {
    public init() {}

    public func importArchive(at zipURL: URL, into cache: AssetCacheStore,
                              progress: ((ZipImportProgress) -> Void)? = nil) throws -> ZipImportSummary {
        let archiveData: Data
        do {
            archiveData = try Data(contentsOf: zipURL, options: [.mappedIfSafe])
        } catch {
            throw ZipImportError.invalidArchive(error.localizedDescription)
        }
        return try importArchiveData(archiveData, archiveName: zipURL.lastPathComponent,
                                     archiveIndex: 1, archiveCount: 1,
                                     into: cache, progress: progress)
    }

    public func importArchives(at zipURLs: [URL], into cache: AssetCacheStore,
                               progress: ((ZipImportProgress) -> Void)? = nil) throws -> ZipImportSummary {
        guard !zipURLs.isEmpty else {
            return ZipImportSummary(assetFiles: 0, partFiles: 0, manifestFiles: 0,
                                    skippedEntries: 0, totalBytes: 0)
        }
        let sorted = zipURLs.sorted {
            $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending
        }
        if sorted.contains(where: { isSplitVolume($0.lastPathComponent) }) {
            var combined = Data()
            for url in sorted {
                do {
                    combined.append(try Data(contentsOf: url, options: [.mappedIfSafe]))
                } catch {
                    throw ZipImportError.invalidArchive(error.localizedDescription)
                }
            }
            return try importArchiveData(combined, archiveName: "分卷资源包",
                                         archiveIndex: 1, archiveCount: 1,
                                         into: cache, progress: progress)
        }
        var summary = ZipImportSummary(assetFiles: 0, partFiles: 0, manifestFiles: 0,
                                       skippedEntries: 0, totalBytes: 0)
        for (index, url) in sorted.enumerated() {
            let data: Data
            do {
                data = try Data(contentsOf: url, options: [.mappedIfSafe])
            } catch {
                throw ZipImportError.invalidArchive(error.localizedDescription)
            }
            let part = try importArchiveData(data, archiveName: url.lastPathComponent,
                                             archiveIndex: index + 1,
                                             archiveCount: sorted.count,
                                             into: cache, progress: progress)
            summary = ZipImportSummary(
                assetFiles: summary.assetFiles + part.assetFiles,
                partFiles: summary.partFiles + part.partFiles,
                manifestFiles: summary.manifestFiles + part.manifestFiles,
                skippedEntries: summary.skippedEntries + part.skippedEntries,
                totalBytes: summary.totalBytes + part.totalBytes
            )
        }
        return summary
    }

    private func isSplitVolume(_ name: String) -> Bool {
        let lower = name.lowercased()
        if lower.hasSuffix(".zip") { return false }
        let parts = lower.split(separator: ".")
        guard let last = parts.last else { return false }
        if last.count >= 2 && last.first == "z" && last.dropFirst().allSatisfy({ $0.isNumber }) {
            return true
        }
        if last.count == 3 && last.allSatisfy({ $0.isNumber }) {
            return true
        }
        return false
    }

    private func importArchiveData(_ archiveData: Data, archiveName: String,
                                   archiveIndex: Int, archiveCount: Int,
                                   into cache: AssetCacheStore,
                                   progress: ((ZipImportProgress) -> Void)?) throws -> ZipImportSummary {
        let entries = try ZipArchiveParser.entries(in: archiveData)
        var assetFiles = 0
        var partFiles = 0
        var manifestFiles = 0
        var skipped = 0
        var processedBytes: Int64 = 0
        var expectedBytes: Int64 = 0
        for entry in entries {
            expectedBytes += Int64(entry.uncompressedSize)
        }
        progress?(ZipImportProgress(archiveIndex: archiveIndex, archiveCount: archiveCount,
                                    archiveName: archiveName, currentEntry: "",
                                    completedFiles: 0, totalFiles: entries.count,
                                    completedBytes: 0, totalBytes: expectedBytes))

        for (index, entry) in entries.enumerated() {
            progress?(ZipImportProgress(archiveIndex: archiveIndex, archiveCount: archiveCount,
                                        archiveName: archiveName, currentEntry: entry.name,
                                        completedFiles: index, totalFiles: entries.count,
                                        completedBytes: processedBytes, totalBytes: expectedBytes))
            if entry.isDirectory {
                skipped += 1
                progress?(ZipImportProgress(archiveIndex: archiveIndex, archiveCount: archiveCount,
                                            archiveName: archiveName, currentEntry: entry.name,
                                            completedFiles: index + 1, totalFiles: entries.count,
                                            completedBytes: processedBytes, totalBytes: expectedBytes))
                continue
            }
            let normalized = try normalizeEntryPath(entry.name)
            let data = try ZipArchiveParser.extract(entry, from: archiveData)
            processedBytes += Int64(data.count)
            let destination = classify(path: normalized)
            switch destination {
            case .manifest:
                guard let text = String(data: data, encoding: .utf8) else {
                    throw ZipImportError.corruptEntry(entry.name)
                }
                try cache.saveRootManifestText(text)
                manifestFiles += 1
            case .part(let file):
                guard let text = String(data: data, encoding: .utf8) else {
                    throw ZipImportError.corruptEntry(entry.name)
                }
                try cache.savePartText(text, file: file)
                partFiles += 1
            case .asset(let path):
                _ = try cache.importAsset(path: path, data: data)
                assetFiles += 1
            case .skip:
                skipped += 1
            }
            progress?(ZipImportProgress(archiveIndex: archiveIndex, archiveCount: archiveCount,
                                        archiveName: archiveName, currentEntry: entry.name,
                                        completedFiles: index + 1, totalFiles: entries.count,
                                        completedBytes: processedBytes, totalBytes: expectedBytes))
        }
        return ZipImportSummary(assetFiles: assetFiles, partFiles: partFiles,
                                manifestFiles: manifestFiles, skippedEntries: skipped,
                                totalBytes: processedBytes)
    }

    private enum Destination {
        case manifest
        case part(String)
        case asset(String)
        case skip
    }

    private func normalizeEntryPath(_ rawName: String) throws -> String {
        var path = rawName.replacingOccurrences(of: "\\", with: "/")
        while path.hasPrefix("./") { path.removeFirst(2) }
        while path.hasPrefix("/") { path.removeFirst() }
        if let range = path.range(of: "/assets/") {
            path = String(path[range.upperBound...])
        } else if path.hasPrefix("assets/") {
            path = String(path.dropFirst("assets/".count))
        } else if let range = path.range(of: "/files/") {
            path = "files/" + String(path[range.upperBound...])
        } else if path.hasPrefix("files/") {
            // already relative to cache files root
        }
        guard !path.isEmpty else { throw ZipImportError.invalidPath(rawName) }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw ZipImportError.invalidPath(rawName)
        }
        return path
    }

    private func classify(path: String) -> Destination {
        if path == "manifest.json" || path == "root-manifest.json" ||
            path == "state/root-manifest.json" {
            return .manifest
        }
        if path.hasPrefix("cache/") {
            let file = String(path.dropFirst("cache/".count))
            if !file.isEmpty && !file.contains("/") { return .part(file) }
        }
        if path.hasPrefix("state/parts/") {
            let file = String(path.dropFirst("state/parts/".count))
            if !file.isEmpty && !file.contains("/") { return .part(file) }
        }
        if path.hasPrefix("files/") {
            let asset = String(path.dropFirst("files/".count))
            if !asset.isEmpty { return .asset(asset) }
        }
        if path.hasPrefix("state/shards/") || path.hasPrefix("resource-cache/") {
            return .skip
        }
        return .asset(path)
    }
}

private struct ZipEntry {
    let name: String
    let method: UInt16
    let crc32: UInt32
    let compressedSize: UInt32
    let uncompressedSize: UInt32
    let localHeaderOffset: UInt32

    var isDirectory: Bool {
        name.hasSuffix("/")
    }
}

private enum ZipArchiveParser {
    static func entries(in data: Data) throws -> [ZipEntry] {
        let eocdOffset = try findEOCD(in: data)
        guard eocdOffset + 22 <= data.count else {
            throw ZipImportError.invalidArchive("EOCD 不完整")
        }
        let totalEntries = Int(readU16(data, eocdOffset + 10))
        let cdSize = Int(readU32(data, eocdOffset + 12))
        let cdOffset = Int(readU32(data, eocdOffset + 16))
        if totalEntries == 0xffff || cdSize == 0xffffffff || cdOffset == 0xffffffff {
            throw ZipImportError.unsupported("暂不支持 ZIP64")
        }
        guard cdOffset >= 0, cdSize >= 0, cdOffset + cdSize <= data.count else {
            throw ZipImportError.invalidArchive("中央目录越界")
        }
        var entries: [ZipEntry] = []
        var offset = cdOffset
        for _ in 0..<totalEntries {
            guard offset + 46 <= data.count, readU32(data, offset) == 0x02014b50 else {
                throw ZipImportError.invalidArchive("中央目录头无效")
            }
            let flags = readU16(data, offset + 8)
            let method = readU16(data, offset + 10)
            let crc = readU32(data, offset + 16)
            let compressed = readU32(data, offset + 20)
            let uncompressed = readU32(data, offset + 24)
            let nameLen = Int(readU16(data, offset + 28))
            let extraLen = Int(readU16(data, offset + 30))
            let commentLen = Int(readU16(data, offset + 32))
            let localOffset = readU32(data, offset + 42)
            guard offset + 46 + nameLen + extraLen + commentLen <= data.count else {
                throw ZipImportError.invalidArchive("中央目录条目越界")
            }
            let nameData = data.subdata(in: (offset + 46)..<(offset + 46 + nameLen))
            let encoding: String.Encoding = (flags & 0x0800) != 0 ? .utf8 : .isoLatin1
            guard let name = (String(data: nameData, encoding: encoding) ?? String(data: nameData, encoding: .utf8)) else {
                throw ZipImportError.invalidArchive("文件名编码无效")
            }
            if compressed == 0xffffffff || uncompressed == 0xffffffff || localOffset == 0xffffffff {
                throw ZipImportError.unsupported("暂不支持 ZIP64 条目：\(name)")
            }
            entries.append(ZipEntry(name: name, method: method, crc32: crc,
                                    compressedSize: compressed,
                                    uncompressedSize: uncompressed,
                                    localHeaderOffset: localOffset))
            offset += 46 + nameLen + extraLen + commentLen
        }
        return entries
    }

    static func extract(_ entry: ZipEntry, from data: Data) throws -> Data {
        let offset = Int(entry.localHeaderOffset)
        guard offset + 30 <= data.count, readU32(data, offset) == 0x04034b50 else {
            throw ZipImportError.corruptEntry(entry.name)
        }
        let nameLen = Int(readU16(data, offset + 26))
        let extraLen = Int(readU16(data, offset + 28))
        let dataStart = offset + 30 + nameLen + extraLen
        let compressedSize = Int(entry.compressedSize)
        guard dataStart >= 0, compressedSize >= 0, dataStart + compressedSize <= data.count else {
            throw ZipImportError.corruptEntry(entry.name)
        }
        let compressedData = data.subdata(in: dataStart..<(dataStart + compressedSize))
        let output: Data
        if entry.method == 0 {
            output = compressedData
        } else if entry.method == 8 {
            output = try inflateRaw(compressedData, expectedLength: Int(entry.uncompressedSize))
        } else {
            throw ZipImportError.unsupported("不支持的压缩方式 \(entry.method)：\(entry.name)")
        }
        guard output.count == Int(entry.uncompressedSize) else {
            throw ZipImportError.corruptEntry(entry.name)
        }
        return output
    }

    private static func inflateRaw(_ data: Data, expectedLength: Int) throws -> Data {
        if expectedLength == 0 { return Data() }
        var output = Data(count: expectedLength)
        let decoded = output.withUnsafeMutableBytes { dstRaw -> Int in
            let dst = dstRaw.bindMemory(to: UInt8.self).baseAddress!
            return data.withUnsafeBytes { srcRaw -> Int in
                let src = srcRaw.bindMemory(to: UInt8.self).baseAddress!
                return compression_decode_buffer(dst, expectedLength, src, data.count,
                                                 nil, COMPRESSION_ZLIB)
            }
        }
        guard decoded == expectedLength else {
            throw ZipImportError.corruptEntry("deflate 解压失败")
        }
        return output
    }

    private static func findEOCD(in data: Data) throws -> Int {
        let minimum = 22
        guard data.count >= minimum else {
            throw ZipImportError.invalidArchive("文件太小")
        }
        let start = max(0, data.count - minimum - 65535)
        var offset = data.count - minimum
        while offset >= start {
            if readU32(data, offset) == 0x06054b50 {
                return offset
            }
            offset -= 1
        }
        throw ZipImportError.invalidArchive("找不到 EOCD")
    }

    private static func readU16(_ data: Data, _ offset: Int) -> UInt16 {
        let i = data.startIndex + offset
        return UInt16(data[i]) | (UInt16(data[i + 1]) << 8)
    }

    private static func readU32(_ data: Data, _ offset: Int) -> UInt32 {
        let i = data.startIndex + offset
        return UInt32(data[i]) | (UInt32(data[i + 1]) << 8) |
            (UInt32(data[i + 2]) << 16) | (UInt32(data[i + 3]) << 24)
    }
}
