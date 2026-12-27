import Foundation

public struct AssetDownloadProgress: Equatable {
    public let totalFiles: Int
    public let completedFiles: Int
    public let totalBytes: Int64
    public let completedBytes: Int64
    public let currentPath: String?
    public let currentFileBytes: Int64

    public init(totalFiles: Int, completedFiles: Int, totalBytes: Int64,
                completedBytes: Int64, currentPath: String?, currentFileBytes: Int64) {
        self.totalFiles = totalFiles
        self.completedFiles = completedFiles
        self.totalBytes = totalBytes
        self.completedBytes = completedBytes
        self.currentPath = currentPath
        self.currentFileBytes = currentFileBytes
    }
}

public struct AssetDownloadSummary: Equatable {
    public let totalFiles: Int
    public let downloadedFiles: Int
    public let skippedFiles: Int
    public let totalBytes: Int64
    public let downloadedBytes: Int64

    public init(totalFiles: Int, downloadedFiles: Int, skippedFiles: Int,
                totalBytes: Int64, downloadedBytes: Int64) {
        self.totalFiles = totalFiles
        self.downloadedFiles = downloadedFiles
        self.skippedFiles = skippedFiles
        self.totalBytes = totalBytes
        self.downloadedBytes = downloadedBytes
    }
}

public final class AssetLibrary {
    private let resources: ResourceClient
    public let cache: AssetCacheStore
    private let maxAttempts: Int
    private let retryDelayNanoseconds: UInt64

    public init(assetsBaseURL: URL, http: HTTPClient, fileDownloader: AssetFileDownloader,
                cache: AssetCacheStore, maxAttempts: Int = 3,
                retryDelayNanoseconds: UInt64 = 250_000_000) {
        let strings = assetsBaseURL.absoluteString
        let siteString: String
        if strings.hasSuffix("/assets/") {
            siteString = String(strings.dropLast("assets/".count))
        } else {
            siteString = "https://tkf.windyc.cymru/"
        }
        let siteURL = URL(string: siteString) ?? URL(string: "https://tkf.windyc.cymru/")!
        let resourceCache = cache.rootURL.appendingPathComponent("resource-cache", isDirectory: true)
        self.resources = ResourceClient(siteBaseURL: siteURL, http: http,
                                        cacheDirectory: resourceCache)
        self.cache = cache
        self.maxAttempts = max(1, maxAttempts)
        self.retryDelayNanoseconds = retryDelayNanoseconds
    }

    public func refreshManifest(gateCookie: String?) async throws -> AssetManifest {
        let data = try await resources.fetchShellData(path: "assets/manifest.json",
                                                      gateCookie: gateCookie)
        guard let text = String(data: data, encoding: .utf8) else {
            throw AssetError.invalidManifest("清单不是 UTF-8 文本")
        }
        let manifest: AssetManifest
        do {
            manifest = try AssetManifestParser.parseRoot(data)
        } catch let error as AssetError {
            throw error
        } catch {
            throw AssetError.invalidManifest(error.localizedDescription)
        }
        try cache.saveRootManifestText(text)
        return manifest
    }

    public func cachedManifest() throws -> AssetManifest? {
        guard let text = cache.loadRootManifestText() else { return nil }
        return try AssetManifestParser.parseRoot(Data(text.utf8))
    }

    public func loadPart(name: String, manifest: AssetManifest,
                         gateCookie: String?) async throws -> [String: AssetEntry] {
        guard let descriptor = manifest.parts[name] else {
            throw AssetError.invalidManifest("不存在的分清单 \(name)")
        }
        if let cached = cache.loadPartText(file: descriptor.file),
           let parsed = try? validatePart(cached, descriptor: descriptor,
                                          file: descriptor.file, manifest: manifest) {
            return parsed
        }
        let text = try await resources.fetchPartText(file: descriptor.file,
                                                     gateCookie: gateCookie)
        let parsed = try validatePart(text, descriptor: descriptor,
                                      file: descriptor.file, manifest: manifest)
        try cache.savePartText(text, file: descriptor.file)
        return parsed
    }

    public func resolveSet(name: String, manifest: AssetManifest, gateCookie: String?,
                           phone: Bool = true) async throws -> [AssetEntry] {
        guard !manifest.partial else { throw AssetError.manifestNotReady }
        guard let descriptor = manifest.sets[name] else { throw AssetError.unknownSet(name) }

        var rowsCache: [String: [String: AssetEntry]] = [:]
        var result: [AssetEntry] = []
        var seen = Set<String>()

        func appendIfNeeded(_ entry: AssetEntry) {
            guard Self.shouldInclude(kind: entry.kind, phone: phone) else { return }
            guard seen.insert(entry.path).inserted else { return }
            result.append(entry)
        }

        for partName in descriptor.parts {
            let rows: [String: AssetEntry]
            if let existing = rowsCache[partName] {
                rows = existing
            } else {
                rows = try await loadPart(name: partName, manifest: manifest,
                                          gateCookie: gateCookie)
                rowsCache[partName] = rows
            }
            for entry in rows.values.sorted(by: { $0.path < $1.path }) {
                appendIfNeeded(entry)
            }
        }

        if let shared = descriptor.shared {
            let paths = try await loadSharedPaths(file: shared, manifest: manifest,
                                                  gateCookie: gateCookie)
            for path in paths {
                let partName = AssetManifestParser.partName(forPath: path)
                let rows: [String: AssetEntry]
                if let existing = rowsCache[partName] {
                    rows = existing
                } else if manifest.parts[partName] != nil {
                    rows = try await loadPart(name: partName, manifest: manifest,
                                              gateCookie: gateCookie)
                    rowsCache[partName] = rows
                } else {
                    rows = [:]
                }
                guard let entry = rows[path] else {
                    throw AssetError.invalidManifest("共享清单引用了不存在的素材：\(path)")
                }
                appendIfNeeded(entry)
            }
        }
        return result
    }

    public func downloadSet(name: String, manifest: AssetManifest, gateCookie: String?,
                            phone: Bool = true,
                            progress: ((AssetDownloadProgress) -> Void)? = nil) async throws -> AssetDownloadSummary {
        let files = try await resolveSet(name: name, manifest: manifest,
                                         gateCookie: gateCookie, phone: phone)
        let totalFiles = files.count
        let totalBytes = files.reduce(Int64(0)) { $0 + $1.size }
        var completedFiles = 0
        var skippedFiles = 0
        var downloadedFiles = 0
        var completedBytes: Int64 = 0
        var downloadedBytes: Int64 = 0

        func report(currentPath: String?, currentFileBytes: Int64) {
            progress?(AssetDownloadProgress(
                totalFiles: totalFiles,
                completedFiles: completedFiles,
                totalBytes: totalBytes,
                completedBytes: completedBytes,
                currentPath: currentPath,
                currentFileBytes: currentFileBytes
            ))
        }

        report(currentPath: nil, currentFileBytes: 0)

        for entry in files {
            if Task.isCancelled { throw AssetError.cancelled }
            if cache.isCached(path: entry.path, entry: entry) {
                completedFiles += 1
                skippedFiles += 1
                completedBytes += entry.size
                report(currentPath: nil, currentFileBytes: 0)
                continue
            }

            let partialURL = cache.partialURL(for: entry.path, fingerprint: entry.contentKey)
            try cache.prepareParentDirectory(for: partialURL)

            var downloaded = false
            var lastError: Error?
            for attempt in 0..<maxAttempts {
                if Task.isCancelled { throw AssetError.cancelled }
                do {
                    try await resources.downloadAsset(
                        relativePath: entry.path,
                        expectedSize: entry.size,
                        gateCookie: gateCookie,
                        to: partialURL
                    ) { written in
                        let clamped = max(0, min(written, entry.size))
                        progress?(AssetDownloadProgress(
                            totalFiles: totalFiles,
                            completedFiles: completedFiles,
                            totalBytes: totalBytes,
                            completedBytes: completedBytes + clamped,
                            currentPath: entry.path,
                            currentFileBytes: clamped
                        ))
                    }
                    if let expectedSHA = entry.sha256 {
                        let actualSHA = try AssetHashing.sha256Hex(fileAt: partialURL)
                        guard actualSHA == expectedSHA else {
                            cache.remove(partialURL)
                            throw AssetError.hashMismatch(file: entry.path)
                        }
                    }
                    try cache.commit(path: entry.path, entry: entry, from: partialURL)
                    downloaded = true
                    break
                } catch let error as AssetError {
                    if error == .gateRequired || error == .cancelled { throw error }
                    lastError = error
                } catch {
                    if Task.isCancelled { throw AssetError.cancelled }
                    lastError = AssetError.network(error.localizedDescription)
                }
                if attempt + 1 < maxAttempts, retryDelayNanoseconds > 0 {
                    try? await Task.sleep(nanoseconds: retryDelayNanoseconds)
                }
            }

            guard downloaded else {
                throw lastError ?? AssetError.invalidResponse
            }
            completedFiles += 1
            downloadedFiles += 1
            completedBytes += entry.size
            downloadedBytes += entry.size
            report(currentPath: entry.path, currentFileBytes: entry.size)
        }

        return AssetDownloadSummary(
            totalFiles: totalFiles,
            downloadedFiles: downloadedFiles,
            skippedFiles: skippedFiles,
            totalBytes: totalBytes,
            downloadedBytes: downloadedBytes
        )
    }

    public static func shouldInclude(kind: String?, phone: Bool) -> Bool {
        guard let kind = kind, !kind.isEmpty else { return true }
        let skipped: Set<Character> = phone ? ["d", "f"] : ["p", "f"]
        return !kind.contains(where: { skipped.contains($0) })
    }

    private func validatePart(_ text: String, descriptor: AssetPartDescriptor?,
                              file: String, manifest: AssetManifest) throws -> [String: AssetEntry] {
        if let expected = manifest.integrity[file] {
            let actual = AssetHashing.sha256Hex(Data(text.utf8))
            guard actual == expected else { throw AssetError.hashMismatch(file: file) }
        }
        let rows = try AssetManifestParser.parsePart(text)
        if let descriptor = descriptor {
            if let count = descriptor.fileCount, rows.count != count {
                throw AssetError.invalidPart("\(file) 条目数不符")
            }
            if let total = descriptor.totalBytes {
                let sum = rows.values.reduce(Int64(0)) { $0 + $1.size }
                guard sum == total else {
                    throw AssetError.invalidPart("\(file) 字节总数不符")
                }
            }
        }
        return rows
    }

    private func loadSharedPaths(file: String, manifest: AssetManifest,
                                 gateCookie: String?) async throws -> [String] {
        if let cached = cache.loadPartText(file: file),
           let paths = try? validateShared(cached, file: file, manifest: manifest) {
            return paths
        }
        let text = try await resources.fetchPartText(file: file, gateCookie: gateCookie)
        let paths = try validateShared(text, file: file, manifest: manifest)
        try cache.savePartText(text, file: file)
        return paths
    }

    private func validateShared(_ text: String, file: String,
                                manifest: AssetManifest) throws -> [String] {
        if let expected = manifest.integrity[file] {
            let actual = AssetHashing.sha256Hex(Data(text.utf8))
            guard actual == expected else { throw AssetError.hashMismatch(file: file) }
        }
        return try AssetManifestParser.parseSharedPaths(text)
    }
}
