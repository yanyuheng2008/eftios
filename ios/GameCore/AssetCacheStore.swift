import Foundation

public actor AssetCacheStore {
    public struct CachedRecord: Sendable, Codable, Equatable {
        public let fingerprint: String
        public let size: Int
        public let fileName: String

        public init(fingerprint: String, size: Int, fileName: String) {
            self.fingerprint = fingerprint
            self.size = size
            self.fileName = fileName
        }
    }

    private let rootURL: URL
    private let fileManager = FileManager.default
    private var index: [String: CachedRecord]?

    public init(rootURL: URL) {
        self.rootURL = rootURL
    }

    private var dataDirectory: URL {
        rootURL.appendingPathComponent("data", isDirectory: true)
    }

    private var partialDirectory: URL {
        rootURL.appendingPathComponent("partial", isDirectory: true)
    }

    private var manifestDirectory: URL {
        rootURL.appendingPathComponent("manifests", isDirectory: true)
    }

    private var indexPath: URL {
        rootURL.appendingPathComponent("index.json")
    }

    private func ensureDirectories() throws {
        do {
            for directory in [rootURL, dataDirectory, partialDirectory, manifestDirectory] {
                try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
            }
        } catch {
            throw AssetError.cache("无法创建缓存目录：\(error.localizedDescription)")
        }
    }

    private func loadIndex() throws -> [String: CachedRecord] {
        if let index {
            return index
        }
        try ensureDirectories()
        guard fileManager.fileExists(atPath: indexPath.path) else {
            index = [:]
            return [:]
        }
        do {
            let data = try Data(contentsOf: indexPath)
            let decoded = try JSONDecoder().decode([String: CachedRecord].self, from: data)
            index = decoded
            return decoded
        } catch {
            throw AssetError.cache("缓存索引损坏。")
        }
    }

    private func saveIndex(_ next: [String: CachedRecord]) throws {
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            let data = try encoder.encode(next)
            try data.write(to: indexPath, options: .atomic)
            index = next
        } catch {
            throw AssetError.cache("写入缓存索引失败：\(error.localizedDescription)")
        }
    }

    public func readData(path: String, expected: AssetEntry) throws -> Data? {
        try AssetPath.isValid(path)
        let records = try loadIndex()
        guard let record = records[path],
              record.fingerprint == expected.fingerprint,
              record.size == expected.size else {
            return nil
        }
        let fileURL = dataDirectory.appendingPathComponent(record.fileName)
        guard let attributes = try? fileManager.attributesOfItem(atPath: fileURL.path),
              let size = (attributes[.size] as? NSNumber)?.intValue,
              size == expected.size else {
            return nil
        }
        let data: Data
        do {
            data = try Data(contentsOf: fileURL)
        } catch {
            return nil
        }
        return data.count == expected.size ? data : nil
    }

    public func storeData(_ data: Data, for path: String, entry: AssetEntry) throws {
        try AssetPath.isValid(path)
        guard data.count == entry.size else {
            throw AssetError.sizeMismatch(path: path, expected: entry.size, actual: data.count)
        }
        try ensureDirectories()
        let fileName = AssetChecksum.sha256Hex(of: Data(path.utf8)) + ".bin"
        let fileURL = dataDirectory.appendingPathComponent(fileName)
        do {
            try data.write(to: fileURL, options: .atomic)
        } catch {
            throw AssetError.cache("写入素材缓存失败：\(error.localizedDescription)")
        }
        var records = try loadIndex()
        records[path] = CachedRecord(
            fingerprint: entry.fingerprint,
            size: entry.size,
            fileName: fileName
        )
        do {
            try saveIndex(records)
        } catch {
            try? fileManager.removeItem(at: fileURL)
            throw error
        }
    }

    public func removeCached(path: String) throws {
        try AssetPath.isValid(path)
        var records = try loadIndex()
        guard let record = records.removeValue(forKey: path) else {
            return
        }
        try saveIndex(records)
        try? fileManager.removeItem(at: dataDirectory.appendingPathComponent(record.fileName))
    }

    public func partialFileURL(path: String, fingerprint: String) throws -> URL {
        try AssetPath.isValid(path)
        try ensureDirectories()
        let name = AssetChecksum.sha256Hex(of: Data("\(path)|\(fingerprint)".utf8)) + ".part"
        return partialDirectory.appendingPathComponent(name)
    }

    public func partialSize(at url: URL) -> Int {
        guard let attributes = try? fileManager.attributesOfItem(atPath: url.path),
              let size = (attributes[.size] as? NSNumber)?.intValue else {
            return 0
        }
        return size
    }

    public func readPartial(at url: URL) throws -> Data {
        do {
            return try Data(contentsOf: url)
        } catch {
            throw AssetError.cache("读取未完成下载失败：\(error.localizedDescription)")
        }
    }

    public func truncatePartial(at url: URL) throws {
        do {
            try ensureDirectories()
            try Data().write(to: url, options: .atomic)
        } catch {
            throw AssetError.cache("清空未完成下载失败：\(error.localizedDescription)")
        }
    }

    public func appendPartial(_ chunk: Data, to url: URL) throws {
        guard !chunk.isEmpty else { return }
        do {
            try ensureDirectories()
            if !fileManager.fileExists(atPath: url.path) {
                try Data().write(to: url, options: .atomic)
            }
            let handle = try FileHandle(forWritingTo: url)
            defer { try? handle.close() }
            _ = try handle.seekToEnd()
            try handle.write(contentsOf: chunk)
        } catch {
            throw AssetError.cache("写入未完成下载失败：\(error.localizedDescription)")
        }
    }

    public func removePartial(at url: URL) throws {
        guard fileManager.fileExists(atPath: url.path) else {
            return
        }
        do {
            try fileManager.removeItem(at: url)
        } catch {
            throw AssetError.cache("清理未完成下载失败：\(error.localizedDescription)")
        }
    }

    private func manifestFileURL(key: String) -> URL {
        manifestDirectory.appendingPathComponent(AssetChecksum.sha256Hex(of: Data(key.utf8)) + ".txt")
    }

    public func loadManifestText(key: String) throws -> Data? {
        try ensureDirectories()
        let url = manifestFileURL(key: key)
        guard fileManager.fileExists(atPath: url.path) else {
            return nil
        }
        do {
            return try Data(contentsOf: url)
        } catch {
            throw AssetError.cache("读取清单缓存失败：\(error.localizedDescription)")
        }
    }

    public func saveManifestText(_ data: Data, key: String) throws {
        try ensureDirectories()
        do {
            try data.write(to: manifestFileURL(key: key), options: .atomic)
        } catch {
            throw AssetError.cache("写入清单缓存失败：\(error.localizedDescription)")
        }
    }
}
