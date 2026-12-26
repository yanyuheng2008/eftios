import Foundation

public struct AssetHTTPRequest: Sendable, Equatable {
    public let url: URL
    public let headers: [String: String]

    public init(url: URL, headers: [String: String] = [:]) {
        self.url = url
        self.headers = headers
    }
}

public enum AssetHTTPEvent: Sendable {
    case response(statusCode: Int, headers: [String: String])
    case data(Data)
}

public protocol AssetHTTPTransport: Sendable {
    func events(for request: AssetHTTPRequest) async throws -> AsyncThrowingStream<AssetHTTPEvent, Error>
}

public struct AssetHTTPResponse: Sendable, Equatable {
    public let statusCode: Int
    public let headers: [String: String]
    public let body: Data

    public init(statusCode: Int, headers: [String: String], body: Data) {
        self.statusCode = statusCode
        self.headers = headers
        self.body = body
    }
}

extension AssetHTTPTransport {
    public func fetch(_ request: AssetHTTPRequest) async throws -> AssetHTTPResponse {
        let stream = try await events(for: request)
        var statusCode: Int?
        var headers: [String: String] = [:]
        var body = Data()
        for try await event in stream {
            switch event {
            case .response(let status, let responseHeaders):
                statusCode = status
                headers = responseHeaders
            case .data(let chunk):
                body.append(chunk)
            }
        }
        guard let statusCode else {
            throw AssetError.invalidResponse("服务器没有返回响应头。")
        }
        return AssetHTTPResponse(statusCode: statusCode, headers: headers, body: body)
    }
}

public enum AssetURLBuilder {
    public static func manifestURL(assetsBaseURL: URL) -> URL {
        assetsBaseURL.appendingPathComponent("manifest.json")
    }

    public static func partURL(assetsBaseURL: URL, file: String) -> URL {
        assetsBaseURL.appendingPathComponent("cache").appendingPathComponent(file)
    }

    public static func assetURL(
        assetsBaseURL: URL,
        path: String,
        fingerprint: String
    ) throws -> URL {
        try AssetPath.isValid(path)
        var url = assetsBaseURL
        for component in path.split(separator: "/", omittingEmptySubsequences: false) {
            url.appendPathComponent(String(component), isDirectory: false)
        }
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw AssetError.invalidConfiguration("素材地址无效。")
        }
        components.queryItems = [URLQueryItem(name: "v", value: fingerprint)]
        guard let result = components.url else {
            throw AssetError.invalidConfiguration("素材地址无效。")
        }
        return result
    }
}

public actor AssetManifestService {
    private let assetsBaseURL: URL
    private let transport: any AssetHTTPTransport
    private let cache: AssetCacheStore
    private let maxAttemptsPerSource: Int

    public init(
        assetsBaseURL: URL,
        transport: any AssetHTTPTransport,
        cache: AssetCacheStore,
        maxAttemptsPerSource: Int = 2
    ) {
        let baseString = assetsBaseURL.absoluteString
        self.assetsBaseURL = baseString.hasSuffix("/")
            ? assetsBaseURL
            : (URL(string: baseString + "/") ?? assetsBaseURL)
        self.transport = transport
        self.cache = cache
        self.maxAttemptsPerSource = max(1, maxAttemptsPerSource)
    }

    public func loadRoot() async throws -> AssetManifest {
        do {
            return try await refreshRoot()
        } catch let error as AssetError {
            if let cached = try? await cache.loadManifestText(key: "root"),
               let manifest = try? AssetManifestParser.parse(cached) {
                return manifest
            }
            throw error
        }
    }

    public func refreshRoot() async throws -> AssetManifest {
        let url = AssetURLBuilder.manifestURL(assetsBaseURL: assetsBaseURL)
        let response: AssetHTTPResponse
        do {
            response = try await transport.fetch(
                AssetHTTPRequest(
                    url: url,
                    headers: ["Accept": "application/json", "Accept-Encoding": "identity"]
                )
            )
        } catch {
            throw AssetError.offline("无法获取素材清单，请检查网络后重试。")
        }
        guard (200..<300).contains(response.statusCode) else {
            throw AssetError.http(status: response.statusCode, url: url.absoluteString)
        }
        let manifest = try AssetManifestParser.parse(response.body)
        try? await cache.saveManifestText(response.body, key: "root")
        return manifest
    }

    public func loadPart(
        file: String,
        manifest: AssetManifest
    ) async throws -> [String: AssetEntry] {
        if let cached = try? await cache.loadManifestText(key: "part:" + file),
           let text = String(data: cached, encoding: .utf8),
           let entries = try? AssetPartParser.parse(text: text, file: file, manifest: manifest) {
            return entries
        }
        let sources = sourceBases(for: manifest)
        var lastError: Error = AssetError.offline("无法获取分清单 \(file)。")
        let totalAttempts = max(1, sources.count * maxAttemptsPerSource)
        for attempt in 0..<totalAttempts {
            let base = sources[attempt % sources.count]
            let url = AssetURLBuilder.partURL(assetsBaseURL: base, file: file)
            do {
                let response = try await transport.fetch(
                    AssetHTTPRequest(
                        url: url,
                        headers: ["Accept": "text/plain", "Accept-Encoding": "identity"]
                    )
                )
                guard (200..<300).contains(response.statusCode) else {
                    throw AssetError.http(status: response.statusCode, url: url.absoluteString)
                }
                guard let text = String(data: response.body, encoding: .utf8) else {
                    throw AssetError.invalidPart(file: file, reason: "不是 UTF-8 文本")
                }
                let entries = try AssetPartParser.parse(text: text, file: file, manifest: manifest)
                try? await cache.saveManifestText(response.body, key: "part:" + file)
                return entries
            } catch let error as AssetError {
                lastError = error
            } catch {
                lastError = AssetError.offline("无法获取分清单 \(file)。")
            }
        }
        throw lastError
    }

    public func loadSharedList(
        file: String,
        manifest: AssetManifest
    ) async throws -> [String] {
        if let cached = try? await cache.loadManifestText(key: "shared:" + file),
           let text = String(data: cached, encoding: .utf8),
           let paths = try? AssetSharedListParser.parse(text: text, file: file, manifest: manifest) {
            return paths
        }
        let sources = sourceBases(for: manifest)
        var lastError: Error = AssetError.offline("无法获取共享清单 \(file)。")
        let totalAttempts = max(1, sources.count * maxAttemptsPerSource)
        for attempt in 0..<totalAttempts {
            let base = sources[attempt % sources.count]
            let url = AssetURLBuilder.partURL(assetsBaseURL: base, file: file)
            do {
                let response = try await transport.fetch(
                    AssetHTTPRequest(
                        url: url,
                        headers: ["Accept": "text/plain", "Accept-Encoding": "identity"]
                    )
                )
                guard (200..<300).contains(response.statusCode) else {
                    throw AssetError.http(status: response.statusCode, url: url.absoluteString)
                }
                guard let text = String(data: response.body, encoding: .utf8) else {
                    throw AssetError.invalidPart(file: file, reason: "不是 UTF-8 文本")
                }
                let paths = try AssetSharedListParser.parse(text: text, file: file, manifest: manifest)
                try? await cache.saveManifestText(response.body, key: "shared:" + file)
                return paths
            } catch let error as AssetError {
                lastError = error
            } catch {
                lastError = AssetError.offline("无法获取共享清单 \(file)。")
            }
        }
        throw lastError
    }

    private func sourceBases(for manifest: AssetManifest) -> [URL] {
        [assetsBaseURL] + AssetMirrorPolicy.validMirrorURLs(
            from: manifest.mirrors,
            assetsBaseURL: assetsBaseURL
        )
    }
}

public actor AssetDownloader {
    private let cache: AssetCacheStore
    private let transport: any AssetHTTPTransport
    private let maxAttemptsPerSource: Int

    public init(
        cache: AssetCacheStore,
        transport: any AssetHTTPTransport,
        maxAttemptsPerSource: Int = 2
    ) {
        self.cache = cache
        self.transport = transport
        self.maxAttemptsPerSource = max(1, maxAttemptsPerSource)
    }

    public func download(
        path: String,
        entry: AssetEntry,
        sources: [URL]
    ) async throws -> Data {
        try AssetPath.isValid(path)
        guard !sources.isEmpty else {
            throw AssetError.invalidConfiguration("没有可用的素材地址。")
        }
        if let cached = try await cache.readData(path: path, expected: entry) {
            return cached
        }
        if entry.size == 0 {
            let empty = Data()
            try await cache.storeData(empty, for: path, entry: entry)
            return empty
        }

        let partialURL = try await cache.partialFileURL(path: path, fingerprint: entry.fingerprint)
        var offset = await cache.partialSize(at: partialURL)
        if offset > entry.size {
            try await cache.removePartial(at: partialURL)
            offset = 0
        }
        if offset == entry.size && entry.size > 0 {
            let data = try await cache.readPartial(at: partialURL)
            if data.count == entry.size {
                try await cache.storeData(data, for: path, entry: entry)
                try? await cache.removePartial(at: partialURL)
                return data
            }
            try await cache.removePartial(at: partialURL)
            offset = 0
        }

        let totalAttempts = max(1, sources.count * maxAttemptsPerSource)
        var attempts = 0
        var lastError: Error = AssetError.offline("素材下载失败。")

        while offset < entry.size && attempts < totalAttempts {
            let base = sources[attempts % sources.count]
            attempts += 1
            do {
                let url = try AssetURLBuilder.assetURL(
                    assetsBaseURL: base,
                    path: path,
                    fingerprint: entry.fingerprint
                )
                var headers = [
                    "Accept": "*/*",
                    "Accept-Encoding": "identity"
                ]
                if offset > 0 {
                    headers["Range"] = "bytes=\(offset)-"
                }
                let stream = try await transport.events(for: AssetHTTPRequest(url: url, headers: headers))
                var sawResponse = false
                for try await event in stream {
                    switch event {
                    case .response(let status, let responseHeaders):
                        sawResponse = true
                        if status == 200 {
                            if offset > 0 {
                                try await cache.truncatePartial(at: partialURL)
                                offset = 0
                            }
                        } else if status == 206 {
                            if let range = Self.headerValue(responseHeaders, name: "Content-Range"),
                               let start = Self.contentRangeStart(range),
                               start != offset {
                                throw AssetError.invalidResponse("断点续传范围不匹配。")
                            }
                        } else if status == 416 {
                            try await cache.removePartial(at: partialURL)
                            offset = 0
                            throw AssetError.http(status: status, url: url.absoluteString)
                        } else {
                            throw AssetError.http(status: status, url: url.absoluteString)
                        }
                    case .data(let chunk):
                        guard sawResponse else {
                            throw AssetError.invalidResponse("数据早于响应头。")
                        }
                        guard !chunk.isEmpty else { continue }
                        if offset + chunk.count > entry.size {
                            try await cache.removePartial(at: partialURL)
                            throw AssetError.sizeMismatch(
                                path: path,
                                expected: entry.size,
                                actual: offset + chunk.count
                            )
                        }
                        try await cache.appendPartial(chunk, to: partialURL)
                        offset += chunk.count
                    }
                }
                guard sawResponse else {
                    throw AssetError.invalidResponse("服务器没有返回响应头。")
                }
                if offset < entry.size {
                    throw AssetError.incomplete(path: path, expected: entry.size, actual: offset)
                }
            } catch let error as AssetError {
                lastError = error
                switch error {
                case .invalidPath, .sizeMismatch:
                    throw error
                default:
                    break
                }
            } catch {
                lastError = AssetError.offline("素材下载连接失败。")
            }
        }

        guard offset == entry.size else {
            throw lastError
        }
        let data = try await cache.readPartial(at: partialURL)
        guard data.count == entry.size else {
            try? await cache.removePartial(at: partialURL)
            throw AssetError.sizeMismatch(path: path, expected: entry.size, actual: data.count)
        }
        try await cache.storeData(data, for: path, entry: entry)
        try? await cache.removePartial(at: partialURL)
        return data
    }

    private static func headerValue(_ headers: [String: String], name: String) -> String? {
        headers.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value
    }

    private static func contentRangeStart(_ value: String) -> Int? {
        let prefix = "bytes "
        guard value.lowercased().hasPrefix(prefix) else {
            return nil
        }
        let rest = value.dropFirst(prefix.count)
        guard let dash = rest.firstIndex(of: "-") else {
            return nil
        }
        return Int(rest[..<dash])
    }
}
