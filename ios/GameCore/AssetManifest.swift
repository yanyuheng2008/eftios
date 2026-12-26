import Foundation
import CoreFoundation
import CryptoKit

public enum AssetError: Error, Equatable, Sendable {
    case invalidManifest(String)
    case invalidPart(file: String, reason: String)
    case checksumMismatch(file: String)
    case invalidPath(String)
    case http(status: Int, url: String)
    case offline(String)
    case invalidConfiguration(String)
    case invalidResponse(String)
    case sizeMismatch(path: String, expected: Int, actual: Int)
    case incomplete(path: String, expected: Int, actual: Int)
    case cache(String)
}

extension AssetError: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .invalidManifest(let reason):
            return "素材清单格式不正确：\(reason)"
        case .invalidPart(let file, let reason):
            return "分清单 \(file) 不正确：\(reason)"
        case .checksumMismatch(let file):
            return "分清单 \(file) 校验失败。"
        case .invalidPath(let path):
            return "素材路径不安全：\(path)"
        case .http(let status, _):
            return "素材请求失败（HTTP \(status)）。"
        case .offline(let message):
            return message
        case .invalidConfiguration(let message):
            return message
        case .invalidResponse(let message):
            return message
        case .sizeMismatch(_, let expected, let actual):
            return "素材长度不符：应为 \(expected)，实际为 \(actual)。"
        case .incomplete(_, let expected, let actual):
            return "素材下载未完成：应为 \(expected)，已收到 \(actual)。"
        case .cache(let message):
            return message
        }
    }
}

public struct AssetEntry: Sendable, Equatable {
    public let size: Int
    public let fingerprint: String
    public let kind: String

    public init(size: Int, fingerprint: String, kind: String = "") {
        self.size = size
        self.fingerprint = fingerprint
        self.kind = kind
    }
}

public struct AssetManifest: Sendable, Equatable {
    public struct PartRow: Sendable, Equatable {
        public let file: String
        public let count: Int?
        public let bytes: Int?

        public init(file: String, count: Int?, bytes: Int?) {
            self.file = file
            self.count = count
            self.bytes = bytes
        }
    }

    public struct SetDefinition: Sendable, Equatable {
        public let title: String?
        public let parts: [String]
        public let shared: String?

        public init(title: String?, parts: [String], shared: String?) {
            self.title = title
            self.parts = parts
            self.shared = shared
        }
    }

    public let version: Int
    public let id: String
    public let parts: [String: PartRow]
    public let sets: [String: SetDefinition]
    public let shell: String?
    public let mirrors: [String]
    public let integrity: [String: String]?
    public let partial: Bool

    public init(
        version: Int,
        id: String,
        parts: [String: PartRow],
        sets: [String: SetDefinition],
        shell: String?,
        mirrors: [String],
        integrity: [String: String]?,
        partial: Bool
    ) {
        self.version = version
        self.id = id
        self.parts = parts
        self.sets = sets
        self.shell = shell
        self.mirrors = mirrors
        self.integrity = integrity
        self.partial = partial
    }

    public func partRow(forFile file: String) -> PartRow? {
        parts.values.first { $0.file == file }
    }
}

public enum AssetPath {
    public static func partName(for path: String) -> String {
        let components = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if components.count > 2, components[0] == "maps" || components[0] == "maps_pc" {
            return components[0] + "/" + components[1]
        }
        return components.first ?? ""
    }

    public static func isValid(_ path: String) throws {
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\\") else {
            throw AssetError.invalidPath(path)
        }
        let components = path.split(separator: "/", omittingEmptySubsequences: false)
        guard !components.isEmpty else {
            throw AssetError.invalidPath(path)
        }
        for component in components {
            let text = String(component)
            guard !text.isEmpty, text != ".", text != ".." else {
                throw AssetError.invalidPath(path)
            }
            guard !text.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) else {
                throw AssetError.invalidPath(path)
            }
        }
    }
}

public enum AssetChecksum {
    public static func sha256Hex(of data: Data) -> String {
        SHA256.hash(data: data).map { byte in
            String(format: "%02x", byte)
        }.joined()
    }

    public static func verify(_ data: Data, matches expectedHex: String) -> Bool {
        sha256Hex(of: data) == expectedHex.lowercased()
    }
}

public enum AssetManifestParser {
    public static func parse(_ data: Data) throws -> AssetManifest {
        let object: Any
        do {
            object = try JSONSerialization.jsonObject(with: data)
        } catch {
            throw AssetError.invalidManifest("不是合法 JSON")
        }
        guard let root = object as? [String: Any] else {
            throw AssetError.invalidManifest("根节点不是对象")
        }
        guard strictInt(root["v"]) == 1 else {
            throw AssetError.invalidManifest("版本不支持")
        }
        guard let id = root["id"] as? String, !id.isEmpty else {
            throw AssetError.invalidManifest("缺少 id")
        }
        guard let rawParts = root["parts"] as? [String: Any] else {
            throw AssetError.invalidManifest("缺少 parts")
        }
        guard let rawSets = root["sets"] as? [String: Any] else {
            throw AssetError.invalidManifest("缺少 sets")
        }

        var integrity: [String: String]?
        if let rawIntegrity = root["integrity"], !(rawIntegrity is NSNull) {
            guard let dictionary = rawIntegrity as? [String: Any] else {
                throw AssetError.invalidManifest("integrity 不是对象")
            }
            var parsed: [String: String] = [:]
            for (file, value) in dictionary {
                guard let hash = value as? String else {
                    throw AssetError.invalidManifest("integrity 内容无效")
                }
                parsed[file] = hash
            }
            integrity = parsed
        }

        func validatedFile(_ value: Any?) throws -> String {
            guard let file = value as? String, isValidFileName(file) else {
                throw AssetError.invalidManifest("文件名无效")
            }
            if let integrity {
                guard let hash = integrity[file], isLowercaseHex64(hash) else {
                    throw AssetError.invalidManifest("缺少文件校验值")
                }
            }
            return file
        }

        var parts: [String: AssetManifest.PartRow] = [:]
        for (name, value) in rawParts {
            guard let row = value as? [Any], !row.isEmpty else {
                throw AssetError.invalidManifest("parts.\(name) 格式无效")
            }
            let file = try validatedFile(row[0])
            if row.count == 1 {
                parts[name] = AssetManifest.PartRow(file: file, count: nil, bytes: nil)
            } else if row.count == 3 {
                guard let count = strictInt(row[1]), count > 0,
                      let bytes = strictInt(row[2]), bytes >= 0 else {
                    throw AssetError.invalidManifest("parts.\(name) 数量或字节无效")
                }
                parts[name] = AssetManifest.PartRow(file: file, count: count, bytes: bytes)
            } else {
                throw AssetError.invalidManifest("parts.\(name) 行长度无效")
            }
        }

        let partial = (root["partial"] as? Bool) ?? false
        var sets: [String: AssetManifest.SetDefinition] = [:]
        for (name, value) in rawSets {
            guard let object = value as? [String: Any],
                  let rawPartNames = object["parts"] as? [Any] else {
                throw AssetError.invalidManifest("sets.\(name) 格式无效")
            }
            var partNames: [String] = []
            for item in rawPartNames {
                guard let partName = item as? String else {
                    throw AssetError.invalidManifest("sets.\(name).parts 无效")
                }
                if !partial && parts[partName] == nil {
                    throw AssetError.invalidManifest("sets.\(name) 引用了未知分清单")
                }
                partNames.append(partName)
            }
            var shared: String?
            if let rawShared = object["shared"], !(rawShared is NSNull) {
                shared = try validatedFile(rawShared)
            }
            sets[name] = AssetManifest.SetDefinition(
                title: object["title"] as? String,
                parts: partNames,
                shared: shared
            )
        }

        var shell: String?
        if let rawShell = root["shell"], !(rawShell is NSNull) {
            shell = try validatedFile(rawShell)
        }

        var mirrors: [String] = []
        if let rawMirrors = root["mirrors"] as? [Any] {
            mirrors = rawMirrors.compactMap { $0 as? String }
        }

        return AssetManifest(
            version: 1,
            id: id,
            parts: parts,
            sets: sets,
            shell: shell,
            mirrors: mirrors,
            integrity: integrity,
            partial: partial
        )
    }

    private static func strictInt(_ value: Any?) -> Int? {
        guard let value, !(value is NSNull), let number = value as? NSNumber else {
            return nil
        }
        if CFGetTypeID(number) == CFBooleanGetTypeID() {
            return nil
        }
        let double = number.doubleValue
        guard double.isFinite, double == double.rounded(),
              double >= Double(Int.min), double <= Double(Int.max) else {
            return nil
        }
        return number.intValue
    }

    private static func isValidFileName(_ file: String) -> Bool {
        let base = file.hasSuffix(".txt") ? String(file.dropLast(4)) : file
        guard !base.isEmpty else { return false }
        return base.utf8.allSatisfy { byte in
            (byte >= 48 && byte <= 57) ||
            (byte >= 65 && byte <= 90) ||
            (byte >= 97 && byte <= 122) ||
            byte == 95 || byte == 45
        }
    }

    private static func isLowercaseHex64(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard bytes.count == 64 else { return false }
        return bytes.allSatisfy { byte in
            (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 102)
        }
    }
}

public enum AssetPartParser {
    public static func parse(
        text: String,
        file: String,
        manifest: AssetManifest
    ) throws -> [String: AssetEntry] {
        try verifyTextBasics(text, file: file, manifest: manifest)
        guard text.hasPrefix("=") else {
            throw AssetError.invalidPart(file: file, reason: "分清单必须以 =目录 开头")
        }
        let lines = String(text.dropLast()).split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        guard !lines.isEmpty else {
            throw AssetError.invalidPart(file: file, reason: "分清单为空")
        }
        var directory = ""
        var entries: [String: AssetEntry] = [:]
        var count = 0
        var totalBytes = 0

        for line in lines {
            guard !line.isEmpty else {
                throw AssetError.invalidPart(file: file, reason: "存在空行")
            }
            if line.hasPrefix("=") {
                let name = String(line.dropFirst())
                directory = name.isEmpty ? "" : name + "/"
                continue
            }
            let fields = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard fields.count >= 3, fields.count <= 4 else {
                throw AssetError.invalidPart(file: file, reason: "字段数量无效")
            }
            let name = fields[0]
            guard !name.isEmpty else {
                throw AssetError.invalidPart(file: file, reason: "文件名为空")
            }
            guard !fields[1].isEmpty,
                  fields[1].utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }),
                  let size = Int(fields[1]) else {
                throw AssetError.invalidPart(file: file, reason: "字节数无效")
            }
            guard !fields[2].isEmpty else {
                throw AssetError.invalidPart(file: file, reason: "指纹为空")
            }
            let path = directory + name
            try AssetPath.isValid(path)
            let entry = AssetEntry(
                size: size,
                fingerprint: fields[2],
                kind: fields.count == 4 ? fields[3] : ""
            )
            entries[path] = entry
            count += 1
            totalBytes += size
        }

        guard count > 0 else {
            throw AssetError.invalidPart(file: file, reason: "没有文件记录")
        }
        if let row = manifest.partRow(forFile: file) {
            if let expectedCount = row.count, expectedCount != count {
                throw AssetError.invalidPart(file: file, reason: "文件数量不符")
            }
            if let expectedBytes = row.bytes, expectedBytes != totalBytes {
                throw AssetError.invalidPart(file: file, reason: "总字节不符")
            }
        }
        return entries
    }

    private static func verifyTextBasics(
        _ text: String,
        file: String,
        manifest: AssetManifest
    ) throws {
        guard !text.isEmpty,
              text.hasSuffix("\n"),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AssetError.invalidPart(file: file, reason: "内容不完整")
        }
        if let expected = manifest.integrity?[file] {
            guard AssetChecksum.verify(Data(text.utf8), matches: expected) else {
                throw AssetError.checksumMismatch(file: file)
            }
        }
    }
}

public enum AssetSharedListParser {
    public static func parse(
        text: String,
        file: String,
        manifest: AssetManifest
    ) throws -> [String] {
        guard !text.isEmpty,
              text.hasSuffix("\n"),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AssetError.invalidPart(file: file, reason: "内容不完整")
        }
        if let expected = manifest.integrity?[file] {
            guard AssetChecksum.verify(Data(text.utf8), matches: expected) else {
                throw AssetError.checksumMismatch(file: file)
            }
        }
        let lines = String(text.dropLast()).split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var paths: [String] = []
        for line in lines {
            guard !line.isEmpty, line.contains("/"),
                  !line.unicodeScalars.contains(where: { $0 == "<" || $0 == ">" || $0 == "\t" || $0 == "\r" || $0 == "\n" }) else {
                throw AssetError.invalidPart(file: file, reason: "共享清单路径无效")
            }
            try AssetPath.isValid(line)
            paths.append(line)
        }
        return paths
    }
}

public enum AssetMirrorPolicy {
    public static func validMirrorURLs(from raw: [String], assetsBaseURL: URL) -> [URL] {
        guard let baseComponents = URLComponents(url: assetsBaseURL, resolvingAgainstBaseURL: false) else {
            return []
        }
        var seen = Set<String>()
        var result: [URL] = []
        for item in raw {
            guard item.hasSuffix("/"),
                  let components = URLComponents(string: item),
                  components.scheme?.lowercased() == "https",
                  let host = components.host, !host.isEmpty,
                  components.user == nil,
                  components.password == nil,
                  components.query == nil,
                  components.fragment == nil,
                  let url = components.url else {
                continue
            }
            let sameOrigin = components.scheme?.lowercased() == baseComponents.scheme?.lowercased() &&
                components.host?.lowercased() == baseComponents.host?.lowercased() &&
                components.port == baseComponents.port
            guard !sameOrigin, !seen.contains(url.absoluteString) else {
                continue
            }
            seen.insert(url.absoluteString)
            result.append(url)
        }
        return result
    }
}
