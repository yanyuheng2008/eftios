import Foundation
import CryptoKit
import Compression
import Security

public struct ResourceLocation: Equatable {
    public let size: Int64
    public let chunks: [String]

    public init(size: Int64, chunks: [String]) {
        self.size = size
        self.chunks = chunks
    }
}

public struct ResourceRelease: Equatable {
    public let version: String
    public let origin: String
    public let epoch: String
    public let chunkSize: Int
    public let mirrors: [String]
    public let assetBases: [String]
    public let root: ResourceLocation
}

public struct ResourceRootIndex: Equatable {
    public let dirs: [String: ResourceLocation]
    public let parts: [String: ResourceLocation]
    public let shell: [String: ResourceLocation]
}

public enum ResourceBucket {
    case site
    case asset
}

public final class ResourceClient {
    private let siteBaseURL: URL
    private let http: HTTPClient
    private let cacheDirectory: URL
    private let siteOrigin: String

    private var activeCookie: String?
    private var release: ResourceRelease?
    private var aesKey: SymmetricKey?
    private var rootIndex: ResourceRootIndex?
    private var dirShards: [String: [String: ResourceLocation]] = [:]

    public init(siteBaseURL: URL = URL(string: "https://tkf.windyc.cymru/")!,
                http: HTTPClient, cacheDirectory: URL) {
        var base = siteBaseURL
        if !base.absoluteString.hasSuffix("/"), let fixed = URL(string: base.absoluteString + "/") {
            base = fixed
        }
        self.siteBaseURL = base
        var origin = base.absoluteString
        if origin.hasSuffix("/") { origin.removeLast() }
        self.siteOrigin = origin
        self.http = http
        self.cacheDirectory = cacheDirectory
    }

    public func fetchShellData(path: String, gateCookie: String?) async throws -> Data {
        let root = try await ensureRootIndex(gateCookie: gateCookie)
        guard let location = root.shell[path] else {
            throw AssetError.resource("根索引缺少文件：\(path)")
        }
        let (release, key) = try await ensureSession(gateCookie: gateCookie)
        return try await fetchFileData(location: location, bucket: .site,
                                       release: release, key: key, gateCookie: gateCookie,
                                       progress: nil)
    }

    public func fetchPartText(file: String, gateCookie: String?) async throws -> String {
        let path = file.hasPrefix("assets/") ? file : "assets/cache/" + file
        let root = try await ensureRootIndex(gateCookie: gateCookie)
        guard let location = root.parts[path] else {
            throw AssetError.resource("根索引缺少分清单：\(path)")
        }
        let (release, key) = try await ensureSession(gateCookie: gateCookie)
        let data = try await fetchFileData(location: location, bucket: .site,
                                           release: release, key: key, gateCookie: gateCookie,
                                           progress: nil)
        guard let text = String(data: data, encoding: .utf8) else {
            throw AssetError.resource("分清单不是 UTF-8 文本")
        }
        return text
    }

    public func fetchAssetData(fullPath: String, gateCookie: String?) async throws -> Data {
        let normalized = normalizeAssetPath(fullPath)
        let (release, key) = try await ensureSession(gateCookie: gateCookie)
        let location = try await assetLocation(path: normalized, release: release,
                                               key: key, gateCookie: gateCookie)
        return try await fetchFileData(location: location, bucket: .asset,
                                       release: release, key: key, gateCookie: gateCookie,
                                       progress: nil)
    }

    public func downloadAsset(relativePath: String, expectedSize: Int64,
                              gateCookie: String?, to destination: URL,
                              progress: ((Int64) -> Void)?) async throws {
        let fullPath = normalizeAssetPath(relativePath.hasPrefix("assets/") ? relativePath : "assets/" + relativePath)
        let (release, key) = try await ensureSession(gateCookie: gateCookie)
        let location = try await assetLocation(path: fullPath, release: release,
                                               key: key, gateCookie: gateCookie)
        guard location.size == expectedSize else {
            throw AssetError.resource("资源大小与清单不符：\(fullPath)")
        }
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: destination.path, contents: nil)
        let handle = try FileHandle(forWritingTo: destination)
        defer { try? handle.close() }
        try handle.truncate(atOffset: 0)

        var written: Int64 = 0
        for hash in location.chunks {
            if Task.isCancelled { throw AssetError.cancelled }
            let piece = try await fetchPiece(hash: hash, bucket: .asset,
                                             release: release, key: key,
                                             gateCookie: gateCookie)
            try handle.write(contentsOf: piece)
            written += Int64(piece.count)
            progress?(written)
        }
        guard written == location.size else {
            throw AssetError.resource("资源长度不符：期望 \(location.size)，实际 \(written)")
        }
    }

    public func resetSession() {
        activeCookie = nil
        release = nil
        aesKey = nil
        rootIndex = nil
        dirShards = [:]
    }

    private func ensureSession(gateCookie: String?) async throws -> (ResourceRelease, SymmetricKey) {
        guard let cookie = gateCookie, !cookie.isEmpty else {
            throw AssetError.gateRequired
        }
        if activeCookie == cookie, let release = release, let key = aesKey {
            return (release, key)
        }
        resetSession()
        activeCookie = cookie
        let jsData = try await requestData(method: "GET", url: siteBaseURL.appendingPathComponent("sw.js"),
                                           headers: baseHeaders(gateCookie: cookie), body: nil)
        guard let js = String(data: jsData, encoding: .utf8) else {
            throw AssetError.resource("sw.js 无法读取")
        }
        let release = try ResourceReleaseParser.parse(js: js, siteOrigin: siteOrigin)
        let key = try await activateDevice(release: release, gateCookie: cookie)
        self.release = release
        self.aesKey = key
        return (release, key)
    }

    private func ensureRootIndex(gateCookie: String?) async throws -> ResourceRootIndex {
        if let rootIndex = rootIndex { return rootIndex }
        let (release, key) = try await ensureSession(gateCookie: gateCookie)
        let data = try await fetchFileData(location: release.root, bucket: .site,
                                           release: release, key: key,
                                           gateCookie: gateCookie, progress: nil)
        let parsed = try ResourceManifestParser.parseRootIndex(data)
        rootIndex = parsed
        return parsed
    }

    private func assetLocation(path: String, release: ResourceRelease,
                               key: SymmetricKey, gateCookie: String?) async throws -> ResourceLocation {
        let root = try await ensureRootIndex(gateCookie: gateCookie)
        let components = path.split(separator: "/").map(String.init)
        let preferred = components.count >= 3 ? components.prefix(3).joined(separator: "/") : "assets/"
        let dirKey: String
        if root.dirs[preferred] != nil {
            dirKey = preferred
        } else if root.dirs["assets/"] != nil {
            dirKey = "assets/"
        } else {
            throw AssetError.resource("根索引缺少目录分片：\(preferred)")
        }
        let shard = try await dirShard(dir: dirKey, root: root, release: release,
                                       key: key, gateCookie: gateCookie)
        guard let location = shard[path] else {
            throw AssetError.resource("目录分片缺少资源：\(path)")
        }
        return location
    }

    private func dirShard(dir: String, root: ResourceRootIndex, release: ResourceRelease,
                          key: SymmetricKey, gateCookie: String?) async throws -> [String: ResourceLocation] {
        if let cached = dirShards[dir] { return cached }
        guard let location = root.dirs[dir] else {
            throw AssetError.resource("目录分片不存在：\(dir)")
        }
        let cacheKey = AssetHashing.sha256Hex(Data(location.chunks.joined(separator: ",").utf8))
        let cacheURL = cacheDirectory.appendingPathComponent("shards", isDirectory: true)
            .appendingPathComponent(cacheKey + ".json")
        if let data = try? Data(contentsOf: cacheURL),
           Int64(data.count) == location.size,
           let parsed = try? ResourceManifestParser.parseAssetShard(data) {
            dirShards[dir] = parsed
            return parsed
        }
        let data = try await fetchFileData(location: location, bucket: .asset,
                                           release: release, key: key,
                                           gateCookie: gateCookie, progress: nil)
        let parsed = try ResourceManifestParser.parseAssetShard(data)
        try? FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(),
                                                 withIntermediateDirectories: true)
        try? data.write(to: cacheURL, options: .atomic)
        dirShards[dir] = parsed
        return parsed
    }

    private func fetchFileData(location: ResourceLocation, bucket: ResourceBucket,
                               release: ResourceRelease, key: SymmetricKey,
                               gateCookie: String?, progress: ((Int64) -> Void)?) async throws -> Data {
        var output = Data()
        output.reserveCapacity(Int(min(location.size, 16 * 1024 * 1024)))
        for hash in location.chunks {
            if Task.isCancelled { throw AssetError.cancelled }
            let piece = try await fetchPiece(hash: hash, bucket: bucket,
                                             release: release, key: key,
                                             gateCookie: gateCookie)
            output.append(piece)
            progress?(Int64(output.count))
        }
        guard Int64(output.count) == location.size else {
            throw AssetError.resource("文件长度不符：期望 \(location.size)，实际 \(output.count)")
        }
        return output
    }

    private func fetchPiece(hash: String, bucket: ResourceBucket, release: ResourceRelease,
                            key: SymmetricKey, gateCookie: String?) async throws -> Data {
        let pkg = try await fetchPackage(hash: hash, bucket: bucket,
                                         release: release, gateCookie: gateCookie)
        return try ResourcePackageCodec.decrypt(pkg, hash: hash,
                                                chunkSize: release.chunkSize, key: key)
    }

    private func fetchPackage(hash: String, bucket: ResourceBucket, release: ResourceRelease,
                              gateCookie: String?) async throws -> Data {
        let cacheURL = packageCacheURL(hash: hash)
        if let cached = try? Data(contentsOf: cacheURL),
           cached.count <= release.chunkSize + 37,
           AssetHashing.sha256Hex(cached) == hash {
            return cached
        }
        try? FileManager.default.removeItem(at: cacheURL)

        let bases: [URL]
        switch bucket {
        case .site:
            bases = [siteBaseURL]
        case .asset:
            bases = release.assetBases.compactMap { URL(string: $0) }
        }
        guard !bases.isEmpty else { throw AssetError.resource("没有可用下载源") }

        let relative = "objects/" + String(hash.prefix(2)) + "/" + hash + ".pkg"
        var lastError: Error = AssetError.resource("分块下载失败：\(hash)")
        for base in bases {
            var url = base
            for component in relative.split(separator: "/") {
                url.appendPathComponent(String(component))
            }
            var headers = baseHeaders(gateCookie: gateCookie)
            headers["Origin"] = siteOrigin
            headers["Referer"] = siteOrigin + "/"
            do {
                let data = try await requestData(method: "GET", url: url, headers: headers, body: nil)
                guard data.count <= release.chunkSize + 37 else {
                    throw AssetError.resource("分块过大")
                }
                guard AssetHashing.sha256Hex(data) == hash else {
                    throw AssetError.resource("分块校验失败：\(hash)")
                }
                try? FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(),
                                                         withIntermediateDirectories: true)
                try? data.write(to: cacheURL, options: .atomic)
                return data
            } catch {
                lastError = error
            }
        }
        throw lastError
    }

    private func packageCacheURL(hash: String) -> URL {
        cacheDirectory.appendingPathComponent("pkgs", isDirectory: true)
            .appendingPathComponent(hash + ".pkg")
    }

    private func baseHeaders(gateCookie: String?) -> [String: String] {
        var headers: [String: String] = ["Accept": "*/*"]
        if let cookie = gateCookie, !cookie.isEmpty {
            headers["Cookie"] = "\(GateService.cookieName)=\(cookie)"
        }
        return headers
    }

    private func requestData(method: String, url: URL, headers: [String: String],
                             body: Data?) async throws -> Data {
        do {
            let response = try await http.send(HTTPRequest(method: method, url: url,
                                                           headers: headers, body: body))
            if response.statusCode == 401 || response.statusCode == 403 {
                throw AssetError.gateRequired
            }
            guard (200...299).contains(response.statusCode) else {
                throw AssetError.http(status: response.statusCode, message: nil)
            }
            return response.body
        } catch let error as AssetError {
            throw error
        } catch {
            throw AssetError.network(error.localizedDescription)
        }
    }

    private func activateDevice(release: ResourceRelease, gateCookie: String) async throws -> SymmetricKey {
        let rsaPrivate = try ResourceCrypto.makeRSAKey()
        let rsaPublic = try ResourceCrypto.publicKeySPKI(from: rsaPrivate, ec: false)
        let ecPrivate = try ResourceCrypto.makeECKey()
        let ecPublic = try ResourceCrypto.publicKeySPKI(from: ecPrivate, ec: true)
        let rsaB64 = rsaPublic.base64EncodedString()
        let ecB64 = ecPublic.base64EncodedString()
        let bindingJSON = "[\"\(rsaB64)\",\"\(ecB64)\"]"
        let binding = AssetHashing.sha256Hex(Data(bindingJSON.utf8))
        let rsaPubHash = AssetHashing.sha256Hex(rsaPublic)

        var headers = baseHeaders(gateCookie: gateCookie)
        headers["Content-Type"] = "application/json"
        headers["Origin"] = siteOrigin
        headers["Referer"] = siteOrigin + "/"

        let challengePayload: [String: Any] = [
            "epoch": release.epoch,
            "device": binding
        ]
        let challengeBody = try JSONSerialization.data(withJSONObject: challengePayload, options: [])
        let challengeData = try await requestData(
            method: "POST", url: siteBaseURL.appendingPathComponent("__vault/challenge"),
            headers: headers, body: challengeBody
        )
        guard let challenge = try? JSONSerialization.jsonObject(with: challengeData) as? [String: Any],
              let nonce = challenge["nonce"] as? String, !nonce.isEmpty else {
            throw AssetError.resource("设备验证挑战失败")
        }

        let activatePayload: [String: Any] = [
            "epoch": release.epoch,
            "publicKey": rsaB64,
            "nonce": nonce,
            "apiKey": ecB64
        ]
        let activateBody = try JSONSerialization.data(withJSONObject: activatePayload, options: [])
        let ticketData = try await requestData(
            method: "POST", url: siteBaseURL.appendingPathComponent("__vault/activate"),
            headers: headers, body: activateBody
        )
        guard let ticket = try? JSONSerialization.jsonObject(with: ticketData) as? [String: Any],
              let messageB64 = ticket["message"] as? String,
              let messageData = Data(base64Encoded: messageB64),
              let message = try? JSONSerialization.jsonObject(with: messageData) as? [String: Any] else {
            throw AssetError.resource("设备激活返回无效")
        }
        if let epoch = message["epoch"] as? String, epoch != release.epoch {
            throw AssetError.resource("设备激活纪元不符")
        }
        if let origin = message["origin"] as? String, origin != siteOrigin {
            throw AssetError.resource("设备激活来源不符")
        }
        if let device = message["device"] as? String, device != rsaPubHash {
            throw AssetError.resource("设备激活绑定不符")
        }
        guard let sealedB64 = message["sealed"] as? String,
              let sealed = Data(base64Encoded: sealedB64) else {
            throw AssetError.resource("设备激活缺少密钥")
        }
        let keyData = try ResourceCrypto.decryptRSA(sealed, privateKey: rsaPrivate)
        guard keyData.count == 32 else {
            throw AssetError.resource("资源密钥长度无效")
        }
        return SymmetricKey(data: keyData)
    }

    private func normalizeAssetPath(_ path: String) -> String {
        if path.hasPrefix("assets/") { return path }
        return "assets/" + path
    }
}

private enum ResourceReleaseParser {
    static func parse(js: String, siteOrigin: String) throws -> ResourceRelease {
        guard let startRange = js.range(of: "release:{message:\"") else {
            throw AssetError.resource("sw.js 缺少版本信息")
        }
        let rest = js[startRange.upperBound...]
        guard let end = rest.firstIndex(of: "\"") else {
            throw AssetError.resource("sw.js 版本信息不完整")
        }
        let b64 = String(rest[..<end])
        guard let data = Data(base64Encoded: b64),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AssetError.resource("版本信息解析失败")
        }
        guard let epoch = obj["epoch"] as? String,
              let chunkNumber = obj["chunk"] as? NSNumber,
              let mirrors = obj["mirrors"] as? [String],
              let rootArray = obj["root"] as? [Any],
              let root = ResourceManifestParser.parseLocation(rootArray) else {
            throw AssetError.resource("版本字段不完整")
        }
        let activeValues = obj["activeMirrors"] as? [Any] ?? []
        let activeIndices = activeValues.compactMap { ($0 as? NSNumber)?.intValue }
        var active: [String] = []
        if !activeIndices.isEmpty {
            for index in activeIndices {
                let mirrorIndex = index - 1
                if mirrorIndex >= 0 && mirrorIndex < mirrors.count {
                    active.append(mirrors[mirrorIndex])
                }
            }
        } else {
            active = mirrors
        }
        if let fallback = obj["fallback"] as? String, !fallback.isEmpty {
            active.append(fallback)
        }
        var seen = Set<String>()
        let bases = active.filter { base in
            base.hasSuffix("/") && seen.insert(base).inserted
        }
        let version = obj["version"] as? String ?? ""
        let origin = obj["origin"] as? String ?? siteOrigin
        return ResourceRelease(version: version, origin: origin, epoch: epoch,
                               chunkSize: chunkNumber.intValue, mirrors: mirrors,
                               assetBases: bases, root: root)
    }
}

private enum ResourceManifestParser {
    static func parseRootIndex(_ data: Data) throws -> ResourceRootIndex {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AssetError.resource("根索引不是 JSON")
        }
        let dirs = try parseLocationMap(obj["dirs"])
        let parts = try parseLocationMap(obj["parts"])
        let shell = try parseLocationMap(obj["shell"])
        return ResourceRootIndex(dirs: dirs, parts: parts, shell: shell)
    }

    static func parseAssetShard(_ data: Data) throws -> [String: ResourceLocation] {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AssetError.resource("目录分片不是 JSON")
        }
        var result: [String: ResourceLocation] = [:]
        for (path, raw) in obj {
            guard let array = raw as? [Any], let location = parseLocation(array) else {
                throw AssetError.resource("目录分片条目无效：\(path)")
            }
            result[path] = location
        }
        return result
    }

    static func parseLocation(_ raw: Any) -> ResourceLocation? {
        guard let array = raw as? [Any], array.count >= 2 else { return nil }
        guard let sizeNumber = array[0] as? NSNumber else { return nil }
        var chunks: [String] = []
        for item in array.dropFirst() {
            guard let hash = item as? String, hash.count == 64 else { return nil }
            chunks.append(hash)
        }
        guard !chunks.isEmpty else { return nil }
        return ResourceLocation(size: sizeNumber.int64Value, chunks: chunks)
    }

    private static func parseLocationMap(_ raw: Any?) throws -> [String: ResourceLocation] {
        guard let obj = raw as? [String: Any] else {
            throw AssetError.resource("根索引字段无效")
        }
        var result: [String: ResourceLocation] = [:]
        for (key, value) in obj {
            guard let location = parseLocation(value) else {
                throw AssetError.resource("根索引条目无效：\(key)")
            }
            result[key] = location
        }
        return result
    }
}

private enum ResourcePackageCodec {
    static func decrypt(_ data: Data, hash: String, chunkSize: Int, key: SymmetricKey) throws -> Data {
        guard data.count >= 21 else {
            throw AssetError.resource("分块包过短：\(hash)")
        }
        guard String(data: data.prefix(4), encoding: .ascii) == "SDC1" else {
            throw AssetError.resource("分块包头无效：\(hash)")
        }
        let version = data[4]
        let plainLength = (UInt32(data[5]) << 24) | (UInt32(data[6]) << 16) |
            (UInt32(data[7]) << 8) | UInt32(data[8])
        guard version <= 1, plainLength <= UInt32(chunkSize) else {
            throw AssetError.resource("分块元数据无效：\(hash)")
        }
        let aad = data.subdata(in: 0..<9)
        let iv = data.subdata(in: 9..<21)
        let cipher = data.subdata(in: 21..<(data.count - 16))
        let tag = data.subdata(in: (data.count - 16)..<data.count)
        let sealed: AES.GCM.SealedBox
        do {
            let nonce = try AES.GCM.Nonce(data: iv)
            sealed = try AES.GCM.SealedBox(nonce: nonce, ciphertext: cipher, tag: tag)
        } catch {
            throw AssetError.resource("分块参数无效：\(hash)")
        }
        let plain: Data
        do {
            plain = try AES.GCM.open(sealed, using: key, authenticating: aad)
        } catch {
            throw AssetError.resource("分块解密失败：\(hash)")
        }
        let output: Data
        if version == 1 {
            output = try ResourceGzip.gunzip(plain, expectedLength: Int(plainLength))
        } else {
            output = plain
        }
        guard output.count == Int(plainLength) else {
            throw AssetError.resource("分块明文长度不符：\(hash)")
        }
        return output
    }
}

private enum ResourceGzip {
    static func gunzip(_ data: Data, expectedLength: Int) throws -> Data {
        guard data.count >= 18, data[0] == 0x1f, data[1] == 0x8b, data[2] == 8 else {
            throw AssetError.resource("gzip 头无效")
        }
        let flags = data[3]
        var pos = 10
        if flags & 0x04 != 0 {
            guard pos + 2 <= data.count else { throw AssetError.resource("gzip extra 不完整") }
            let length = Int(data[pos]) | (Int(data[pos + 1]) << 8)
            pos += 2 + length
        }
        if flags & 0x08 != 0 {
            while pos < data.count && data[pos] != 0 { pos += 1 }
            pos += 1
        }
        if flags & 0x10 != 0 {
            while pos < data.count && data[pos] != 0 { pos += 1 }
            pos += 1
        }
        if flags & 0x02 != 0 {
            pos += 2
        }
        guard pos >= 0, pos <= data.count - 8 else {
            throw AssetError.resource("gzip 数据范围无效")
        }
        let deflated = data.subdata(in: pos..<(data.count - 8))
        guard expectedLength >= 0 else { throw AssetError.resource("gzip 长度无效") }
        if expectedLength == 0 { return Data() }
        var output = Data(count: expectedLength)
        let decoded = output.withUnsafeMutableBytes { dstRaw -> Int in
            let dst = dstRaw.bindMemory(to: UInt8.self).baseAddress!
            return deflated.withUnsafeBytes { srcRaw -> Int in
                let src = srcRaw.bindMemory(to: UInt8.self).baseAddress!
                return compression_decode_buffer(dst, expectedLength, src, deflated.count,
                                                 nil, COMPRESSION_ZLIB)
            }
        }
        guard decoded == expectedLength else {
            throw AssetError.resource("gzip 解压失败")
        }
        return output
    }
}

private enum ResourceCrypto {
    static func makeRSAKey() throws -> SecKey {
        let attrs: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
            kSecAttrKeySizeInBits as String: 2048,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: false
            ]
        ]
        var error: Unmanaged<CFError>?
        guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error) else {
            throw AssetError.resource("无法生成 RSA 密钥")
        }
        return key
    }

    static func makeECKey() throws -> SecKey {
        let attrs: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: false
            ]
        ]
        var error: Unmanaged<CFError>?
        guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error) else {
            throw AssetError.resource("无法生成 EC 密钥")
        }
        return key
    }

    static func publicKeySPKI(from privateKey: SecKey, ec: Bool) throws -> Data {
        guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
            throw AssetError.resource("无法导出公钥")
        }
        var error: Unmanaged<CFError>?
        guard let rawData = SecKeyCopyExternalRepresentation(publicKey, &error) else {
            throw AssetError.resource("无法导出公钥数据")
        }
        let raw = rawData as Data
        if ec {
            guard raw.count == 65, raw[0] == 0x04 else {
                throw AssetError.resource("EC 公钥格式无效")
            }
            let algId = Data([0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
                              0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07])
            let bitString = Data([0x03, 0x42, 0x00]) + raw
            return derSequence(algId + bitString)
        }
        let algId = Data([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01,
                          0x01, 0x01, 0x05, 0x00])
        let bitString = Data([0x03]) + derLength(raw.count + 1) + Data([0x00]) + raw
        return derSequence(algId + bitString)
    }

    static func decryptRSA(_ cipher: Data, privateKey: SecKey) throws -> Data {
        let algorithm = SecKeyAlgorithm.rsaEncryptionOAEPSHA256
        guard SecKeyIsAlgorithmSupported(privateKey, .decrypt, algorithm) else {
            throw AssetError.resource("不支持 RSA-OAEP 解密")
        }
        var error: Unmanaged<CFError>?
        guard let plainData = SecKeyCreateDecryptedData(privateKey, algorithm,
                                                        cipher as CFData, &error) else {
            throw AssetError.resource("RSA 密钥解封失败")
        }
        return plainData as Data
    }

    private static func derSequence(_ content: Data) -> Data {
        Data([0x30]) + derLength(content.count) + content
    }

    private static func derLength(_ length: Int) -> Data {
        if length < 0x80 { return Data([UInt8(length)]) }
        if length <= 0xff { return Data([0x81, UInt8(length)]) }
        return Data([0x82, UInt8((length >> 8) & 0xff), UInt8(length & 0xff)])
    }
}
