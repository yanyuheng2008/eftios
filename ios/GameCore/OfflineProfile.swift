import Foundation

public struct OfflineProfile: Codable, Equatable {
    public var nickname: String
    public var side: String
    public var created: Int64

    public init(nickname: String, side: String, created: Int64) {
        self.nickname = nickname
        self.side = side
        self.created = created
    }

    public static func makeDefault(now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> OfflineProfile {
        OfflineProfile(nickname: "独行者", side: "USEC", created: now)
    }
}

public enum OfflineProfileError: Error, Equatable, LocalizedError {
    case invalidNickname
    case invalidSide
    case storage(String)

    public var errorDescription: String? {
        switch self {
        case .invalidNickname:
            return "昵称需为 1–8 个汉字、字母、数字、空格、下划线或短横线。"
        case .invalidSide:
            return "阵营只能是 USEC 或 BEAR。"
        case .storage(let message):
            return "离线档案保存失败：\(message)"
        }
    }
}

public enum OfflineProfileValidator {
    public static func normalizeNickname(_ raw: String) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 8 else {
            throw OfflineProfileError.invalidNickname
        }
        let valid = trimmed.unicodeScalars.allSatisfy { scalar in
            let value = scalar.value
            if (value >= 48 && value <= 57) || (value >= 65 && value <= 90) ||
                (value >= 97 && value <= 122) {
                return true
            }
            if value == 32 || value == 45 || value == 95 {
                return true
            }
            return value >= 0x3400 && value <= 0x9fff
        }
        guard valid else { throw OfflineProfileError.invalidNickname }
        return trimmed
    }

    public static func validateSide(_ raw: String) throws -> String {
        let value = raw.uppercased()
        guard value == "USEC" || value == "BEAR" else {
            throw OfflineProfileError.invalidSide
        }
        return value
    }
}

public protocol OfflineProfileStoring {
    func load() -> OfflineProfile?
    func save(_ profile: OfflineProfile) throws
}

public final class InMemoryOfflineProfileStore: OfflineProfileStoring {
    private var profile: OfflineProfile?

    public init(profile: OfflineProfile? = nil) {
        self.profile = profile
    }

    public func load() -> OfflineProfile? {
        profile
    }

    public func save(_ profile: OfflineProfile) throws {
        self.profile = profile
    }
}
