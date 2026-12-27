import Foundation
import CryptoKit

public struct AssetEntry: Equatable {
    public let path: String
    public let size: Int64
    public let fingerprint: String
    public let kind: String?
    public let sha256: String?

    public init(path: String, size: Int64, fingerprint: String, kind: String? = nil,
                sha256: String? = nil) {
        self.path = path
        self.size = size
        self.fingerprint = fingerprint
        self.kind = kind
        self.sha256 = sha256
    }

    public var contentKey: String {
        sha256 ?? fingerprint
    }
}

public struct AssetPartDescriptor: Equatable {
    public let file: String
    public let fileCount: Int?
    public let totalBytes: Int64?

    public init(file: String, fileCount: Int? = nil, totalBytes: Int64? = nil) {
        self.file = file
        self.fileCount = fileCount
        self.totalBytes = totalBytes
    }
}

public struct AssetSetDescriptor: Equatable {
    public let title: String?
    public let parts: [String]
    public let shared: String?

    public init(title: String? = nil, parts: [String], shared: String? = nil) {
        self.title = title
        self.parts = parts
        self.shared = shared
    }
}

public struct AssetManifest: Equatable {
    public let version: Int
    public let id: String
    public let shell: String?
    public let partial: Bool
    public let mirrors: [String]
    public let resourceHash: String?
    public let integrity: [String: String]
    public let parts: [String: AssetPartDescriptor]
    public let sets: [String: AssetSetDescriptor]

    public init(version: Int, id: String, shell: String? = nil, partial: Bool = false,
                mirrors: [String] = [], resourceHash: String? = nil,
                integrity: [String: String] = [:],
                parts: [String: AssetPartDescriptor], sets: [String: AssetSetDescriptor]) {
        self.version = version
        self.id = id
        self.shell = shell
        self.partial = partial
        self.mirrors = mirrors
        self.resourceHash = resourceHash
        self.integrity = integrity
        self.parts = parts
        self.sets = sets
    }
}

public enum AssetError: Error, Equatable, LocalizedError {
    case invalidManifest(String)
    case invalidPart(String)
    case unknownSet(String)
    case manifestNotReady
    case invalidPath(String)
    case hashMismatch(file: String)
    case http(status: Int, message: String?)
    case gateRequired
    case network(String)
    case downloadIncomplete(expected: Int64, actual: Int64)
    case cancelled
    case cache(String)
    case resource(String)
    case invalidResponse

    public var errorDescription: String? {
        switch self {
        case .invalidManifest(let message):
            return "素材清单无效：\(message)"
        case .invalidPart(let message):
            return "素材分清单无效：\(message)"
        case .unknownSet(let name):
            return "找不到素材组：\(name)"
        case .manifestNotReady:
            return "素材清单还没准备好，请稍后重试。"
        case .invalidPath(let path):
            return "素材路径无效：\(path)"
        case .hashMismatch(let file):
            return "素材校验失败：\(file)"
        case .http(let status, let message):
            return message ?? "素材请求失败（HTTP \(status)）。"
        case .gateRequired:
            return "访问码已失效，请重新输入访问码。"
        case .network(let message):
            return "素材下载网络错误：\(message)"
        case .downloadIncomplete(let expected, let actual):
            return "素材大小不符：期望 \(expected) 字节，实际 \(actual) 字节。"
        case .cancelled:
            return "下载已取消，已下载部分会保留。"
        case .cache(let message):
            return "本地素材缓存错误：\(message)"
        case .resource(let message):
            return "资源加载失败：\(message)"
        case .invalidResponse:
            return "素材服务器返回的数据格式不对。"
        }
    }
}

public enum AssetHashing {
    public static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    public static func sha256Hex(fileAt url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let data = handle.readData(ofLength: 1024 * 1024)
            if data.isEmpty { break }
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

public enum AssetManifestParser {
    public static func parseRoot(_ data: Data) throws -> AssetManifest {
        let dto: RootDTO
        do {
            dto = try JSONDecoder().decode(RootDTO.self, from: data)
        } catch {
            throw AssetError.invalidManifest("JSON 解析失败")
        }
        guard dto.v == 1, !dto.id.isEmpty else {
            throw AssetError.invalidManifest("版本或 ID 不受支持")
        }
        let partial = dto.partial ?? false
        let integrity = dto.integrity ?? [:]
        let hasIntegrity = dto.integrity != nil
        if let shell = dto.shell, !isValidFileToken(shell, integrity: integrity, hasIntegrity: hasIntegrity) {
            throw AssetError.invalidManifest("shell 文件无效")
        }
        var parts: [String: AssetPartDescriptor] = [:]
        for (name, rawRow) in dto.parts {
            guard !name.isEmpty, rawRow.count == 1 || rawRow.count == 3 else {
                throw AssetError.invalidManifest("parts.\(name) 格式无效")
            }
            guard let first = rawRow.first,
                  case .string(let file) = first,
                  isValidFileToken(file, integrity: integrity, hasIntegrity: hasIntegrity) else {
                throw AssetError.invalidManifest("parts.\(name) 文件名无效")
            }
            var count: Int?
            var bytes: Int64?
            if rawRow.count == 3 {
                guard case .int(let rawCount) = rawRow[1], rawCount > 0,
                      case .int(let rawBytes) = rawRow[2], rawBytes >= 0 else {
                    throw AssetError.invalidManifest("parts.\(name) 计数或字节数无效")
                }
                count = rawCount
                bytes = Int64(rawBytes)
            }
            parts[name] = AssetPartDescriptor(file: file, fileCount: count, totalBytes: bytes)
        }
        var sets: [String: AssetSetDescriptor] = [:]
        for (name, rawSet) in dto.sets {
            guard !name.isEmpty else {
                throw AssetError.invalidManifest("素材组名为空")
            }
            for partName in rawSet.parts where !partial && parts[partName] == nil {
                throw AssetError.invalidManifest("素材组 \(name) 引用了不存在的分清单 \(partName)")
            }
            if let shared = rawSet.shared,
               !isValidFileToken(shared, integrity: integrity, hasIntegrity: hasIntegrity) {
                throw AssetError.invalidManifest("素材组 \(name) 的共享清单无效")
            }
            sets[name] = AssetSetDescriptor(title: rawSet.title, parts: rawSet.parts, shared: rawSet.shared)
        }
        return AssetManifest(
            version: dto.v,
            id: dto.id,
            shell: dto.shell,
            partial: partial,
            mirrors: dto.mirrors ?? [],
            resourceHash: dto.resourceHash,
            integrity: integrity,
            parts: parts,
            sets: sets
        )
    }

    public static func parsePart(_ text: String) throws -> [String: AssetEntry] {
        guard !text.isEmpty else { throw AssetError.invalidPart("内容为空") }
        var rows: [String: AssetEntry] = [:]
        var directory = ""
        for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
            var line = String(rawLine)
            if line.hasSuffix("\r") { line.removeLast() }
            if line.isEmpty { continue }
            if line.hasPrefix("=") {
                let value = String(line.dropFirst())
                if value.isEmpty {
                    directory = ""
                } else {
                    try validateAssetPath(value)
                    directory = value + "/"
                }
                continue
            }
            let fields = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard fields.count == 3 || fields.count == 4 || fields.count == 5,
                  !fields[0].isEmpty,
                  let size = Int64(fields[1]), size >= 0,
                  !fields[2].isEmpty else {
                throw AssetError.invalidPart("条目格式无效：\(line)")
            }
            let path = directory + fields[0]
            try validateAssetPath(path)
            let kind: String?
            if fields.count >= 4 && !fields[3].isEmpty {
                kind = fields[3]
            } else {
                kind = nil
            }
            var sha256: String?
            if fields.count == 5 {
                guard isValidHexSHA256(fields[4]) else {
                    throw AssetError.invalidPart("条目 SHA-256 无效：\(line)")
                }
                sha256 = fields[4]
            }
            rows[path] = AssetEntry(path: path, size: size, fingerprint: fields[2],
                                    kind: kind, sha256: sha256)
        }
        guard !rows.isEmpty else { throw AssetError.invalidPart("没有素材条目") }
        return rows
    }

    public static func parseSharedPaths(_ text: String) throws -> [String] {
        guard !text.isEmpty else { throw AssetError.invalidPart("共享清单为空") }
        var paths: [String] = []
        var seen = Set<String>()
        for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
            var line = String(rawLine)
            if line.hasSuffix("\r") { line.removeLast() }
            if line.isEmpty { continue }
            guard !line.contains("\t") else {
                throw AssetError.invalidPart("共享清单包含非法字段")
            }
            try validateAssetPath(line)
            if seen.insert(line).inserted {
                paths.append(line)
            }
        }
        guard !paths.isEmpty else { throw AssetError.invalidPart("共享清单没有路径") }
        return paths
    }

    public static func partName(forPath path: String) -> String {
        let parts = path.split(separator: "/").map(String.init)
        guard let first = parts.first else { return "" }
        if (first == "maps" || first == "maps_pc") && parts.count > 2 {
            return first + "/" + parts[1]
        }
        return first
    }

    public static func validateAssetPath(_ path: String) throws {
        guard !path.isEmpty,
              !path.hasPrefix("/"),
              !path.contains("\\"),
              !path.contains("\0") else {
            throw AssetError.invalidPath(path)
        }
        let components = path.split(separator: "/", omittingEmptySubsequences: false)
        guard components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw AssetError.invalidPath(path)
        }
    }

    public static func isValidHexSHA256(_ value: String) -> Bool {
        guard value.utf8.count == 64 else { return false }
        return value.utf8.allSatisfy { byte in
            (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 102)
        }
    }

    private static func isValidFileToken(_ value: String, integrity: [String: String],
                                         hasIntegrity: Bool) -> Bool {
        let body: Substring
        if value.hasSuffix(".txt") {
            body = value.dropLast(4)
        } else {
            body = value[...]
        }
        guard !body.isEmpty,
              body.utf8.allSatisfy({ byte in
                  (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) ||
                  (byte >= 97 && byte <= 122) || byte == 95 || byte == 45
              }) else {
            return false
        }
        if hasIntegrity {
            guard let expected = integrity[value], isValidHexSHA256(expected) else {
                return false
            }
        }
        return true
    }
}

private enum JSONValue: Decodable {
    case string(String)
    case int(Int)
    case double(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Int.self) {
            self = .int(value)
        } else if let value = try? container.decode(Double.self) {
            self = .double(value)
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else {
            throw AssetError.invalidResponse
        }
    }
}

private struct RootDTO: Decodable {
    let v: Int
    let id: String
    let shell: String?
    let partial: Bool?
    let mirrors: [String]?
    let resourceHash: String?
    let integrity: [String: String]?
    let parts: [String: [JSONValue]]
    let sets: [String: SetDTO]
}

private struct SetDTO: Decodable {
    let title: String?
    let parts: [String]
    let shared: String?
}
