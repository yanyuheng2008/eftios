import Foundation

public struct CachedAsset: Codable, Equatable {
    public let fingerprint: String
    public let size: Int64

    public init(fingerprint: String, size: Int64) {
        self.fingerprint = fingerprint
        self.size = size
    }
}

public struct AssetCacheStats: Equatable {
    public let fileCount: Int
    public let totalBytes: Int64

    public init(fileCount: Int, totalBytes: Int64) {
        self.fileCount = fileCount
        self.totalBytes = totalBytes
    }
}

public final class AssetCacheStore {
    public let rootURL: URL
    private let fileManager: FileManager
    private let lock = NSLock()
    private var index: [String: CachedAsset]
    private var indexLoaded = false

    public init(rootURL: URL, fileManager: FileManager = .default) {
        self.rootURL = rootURL
        self.fileManager = fileManager
        self.index = [:]
    }

    public func prepare() throws {
        do {
            try fileManager.createDirectory(at: stateDirectory, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: partsDirectory, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: partialsDirectory, withIntermediateDirectories: true)
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }

    public func loadRootManifestText() -> String? {
        lock.lock(); defer { lock.unlock() }
        guard let data = try? Data(contentsOf: rootManifestURL) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func saveRootManifestText(_ text: String) throws {
        try writeData(Data(text.utf8), to: rootManifestURL, createDirectories: true)
    }

    public func loadPartText(file: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        guard let data = try? Data(contentsOf: partTextURL(file: file)) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func savePartText(_ text: String, file: String) throws {
        try writeData(Data(text.utf8), to: partTextURL(file: file), createDirectories: true)
    }

    public func contentURL(for path: String) -> URL {
        filesDirectory.appendingPathComponent(safeRelativePath(path))
    }

    public func partialURL(for path: String, fingerprint: String) -> URL {
        let safeFingerprint = fingerprint.utf8.allSatisfy { byte in
            (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) ||
            (byte >= 97 && byte <= 122) || byte == 95 || byte == 45
        } ? fingerprint : "invalid"
        return partialsDirectory
            .appendingPathComponent(safeRelativePath(path) + "." + safeFingerprint + ".part")
    }

    public func prepareParentDirectory(for url: URL) throws {
        do {
            try fileManager.createDirectory(at: url.deletingLastPathComponent(),
                                            withIntermediateDirectories: true)
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }

    public func isCached(path: String, entry: AssetEntry) -> Bool {
        lock.lock(); defer { lock.unlock() }
        ensureIndexLoadedLocked()
        _ = path
        guard let meta = index[path],
              meta.fingerprint == entry.contentKey,
              meta.size == entry.size else {
            return false
        }
        let url = contentURL(for: path)
        guard let values = try? url.resourceValues(forKeys: [.fileSizeKey]),
              let fileSize = values.fileSize,
              Int64(fileSize) == entry.size else {
            return false
        }
        return true
    }

    public func fileSize(at url: URL) -> Int64 {
        guard let values = try? url.resourceValues(forKeys: [.fileSizeKey]),
              let size = values.fileSize else {
            return 0
        }
        return Int64(size)
    }

    public func remove(_ url: URL) {
        try? fileManager.removeItem(at: url)
    }

    public func commit(path: String, entry: AssetEntry, from partialURL: URL) throws {
        lock.lock(); defer { lock.unlock() }
        ensureIndexLoadedLocked()
        let finalURL = contentURL(for: path)
        do {
            try fileManager.createDirectory(at: finalURL.deletingLastPathComponent(),
                                            withIntermediateDirectories: true)
            if fileManager.fileExists(atPath: finalURL.path) {
                try fileManager.removeItem(at: finalURL)
            }
            try fileManager.moveItem(at: partialURL, to: finalURL)
            index[path] = CachedAsset(fingerprint: entry.contentKey, size: entry.size)
            try persistIndexLocked()
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }

    public func storeData(path: String, entry: AssetEntry, data: Data) throws {
        lock.lock(); defer { lock.unlock() }
        ensureIndexLoadedLocked()
        let finalURL = contentURL(for: path)
        do {
            try fileManager.createDirectory(at: finalURL.deletingLastPathComponent(),
                                            withIntermediateDirectories: true)
            try data.write(to: finalURL, options: .atomic)
            index[path] = CachedAsset(fingerprint: entry.contentKey, size: entry.size)
            try persistIndexLocked()
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }

    public func cachedData(path: String, entry: AssetEntry) -> Data? {
        guard isCached(path: path, entry: entry) else { return nil }
        return try? Data(contentsOf: contentURL(for: path))
    }

    @discardableResult
    public func importAsset(path: String, data: Data) throws -> CachedAsset {
        lock.lock(); defer { lock.unlock() }
        ensureIndexLoadedLocked()
        let finalURL = contentURL(for: path)
        let sha = AssetHashing.sha256Hex(data)
        do {
            try fileManager.createDirectory(at: finalURL.deletingLastPathComponent(),
                                            withIntermediateDirectories: true)
            try data.write(to: finalURL, options: .atomic)
            let meta = CachedAsset(fingerprint: sha, size: Int64(data.count))
            index[path] = meta
            try persistIndexLocked()
            return meta
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }

    public func cacheStats() -> AssetCacheStats {
        lock.lock(); defer { lock.unlock() }
        ensureIndexLoadedLocked()
        var bytes: Int64 = 0
        for meta in index.values {
            bytes += meta.size
        }
        return AssetCacheStats(fileCount: index.count, totalBytes: bytes)
    }

    public func clear() throws {
        lock.lock(); defer { lock.unlock() }
        do {
            if fileManager.fileExists(atPath: rootURL.path) {
                try fileManager.removeItem(at: rootURL)
            }
            index = [:]
            indexLoaded = true
            try fileManager.createDirectory(at: stateDirectory, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: partsDirectory, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: partialsDirectory, withIntermediateDirectories: true)
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }

    private var stateDirectory: URL { rootURL.appendingPathComponent("state", isDirectory: true) }
    private var partsDirectory: URL { stateDirectory.appendingPathComponent("parts", isDirectory: true) }
    private var filesDirectory: URL { rootURL.appendingPathComponent("files", isDirectory: true) }
    private var partialsDirectory: URL { rootURL.appendingPathComponent("partials", isDirectory: true) }
    private var rootManifestURL: URL { stateDirectory.appendingPathComponent("root-manifest.json") }
    private var indexURL: URL { stateDirectory.appendingPathComponent("index.json") }

    private func partTextURL(file: String) -> URL {
        let safe: String
        if file.utf8.allSatisfy({ byte in
            (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) ||
            (byte >= 97 && byte <= 122) || byte == 95 || byte == 45 || byte == 46
        }) && !file.contains("..") {
            safe = file
        } else {
            safe = "invalid-" + String(AssetHashing.sha256Hex(Data(file.utf8)).prefix(16))
        }
        return partsDirectory.appendingPathComponent(safe)
    }

    private func safeRelativePath(_ path: String) -> String {
        // Callers validate manifest paths; this defensive fallback avoids escaping the cache root.
        do {
            try AssetManifestParser.validateAssetPath(path)
            return path
        } catch {
            return "invalid-" + String(AssetHashing.sha256Hex(Data(path.utf8)).prefix(24))
        }
    }

    private func loadIndexLocked() {
        guard !indexLoaded else { return }
        indexLoaded = true
        guard let data = try? Data(contentsOf: indexURL),
              let decoded = try? JSONDecoder().decode([String: CachedAsset].self, from: data) else {
            index = [:]
            return
        }
        index = decoded
    }

    private func ensureIndexLoadedLocked() {
        loadIndexLocked()
    }

    private func persistIndexLocked() throws {
        let data = try JSONEncoder().encode(index)
        try fileManager.createDirectory(at: stateDirectory, withIntermediateDirectories: true)
        try data.write(to: indexURL, options: .atomic)
    }

    private func writeData(_ data: Data, to url: URL, createDirectories: Bool) throws {
        do {
            if createDirectories {
                try fileManager.createDirectory(at: url.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
            }
            try data.write(to: url, options: .atomic)
        } catch {
            throw AssetError.cache(error.localizedDescription)
        }
    }
}
