import Foundation

public enum AccountKind: String, Sendable, Codable, Equatable {
    case login
    case register
}

public struct DeviceIdentity: Sendable, Codable, Equatable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct AuthSession: Sendable, Codable, Equatable {
    public let subject: String
    public let token: String
    public let name: String
    public let nickname: String

    public init(subject: String, token: String, name: String = "", nickname: String = "") {
        self.subject = subject
        self.token = token
        self.name = name
        self.nickname = nickname
    }
}

public enum AuthError: Error, Equatable, Sendable {
    case invalidConfiguration(String)
    case invalidInput(String)
    case alreadyAuthenticated
    case notAuthenticated
    case server(status: Int, code: String?, message: String)
    case unauthorizedExpired
    case invalidResponse
    case offline
    case storage(String)
}

extension AuthError: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .invalidConfiguration(let message):
            return message
        case .invalidInput(let message):
            return message
        case .alreadyAuthenticated:
            return "当前已经登录，请先退出原账号。"
        case .notAuthenticated:
            return "请先登录。"
        case .server(_, _, let message):
            return message
        case .unauthorizedExpired:
            return "登录失效了，请重新登录。"
        case .invalidResponse:
            return "服务器返回的登录数据不完整，请稍后重试。"
        case .offline:
            return "未收到服务器确认，请联网后重试。"
        case .storage(let message):
            return message
        }
    }
}

public enum AuthPolicy {
    public static let maxFieldLength = 64

    public static func isValidSubject(_ subject: String) -> Bool {
        let bytes = Array(subject.utf8)
        guard bytes.count == 32 else { return false }
        return bytes.allSatisfy { byte in
            (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 102)
        }
    }

    public static func normalizedAccountName(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func validateInput(
        kind: AccountKind,
        name: String,
        password: String,
        confirmation: String? = nil
    ) throws -> (name: String, password: String) {
        let normalized = normalizedAccountName(name)
        guard !normalized.isEmpty else {
            throw AuthError.invalidInput("请输入账号。")
        }
        guard normalized.count <= maxFieldLength else {
            throw AuthError.invalidInput("账号不能超过 \(maxFieldLength) 个字符。")
        }
        guard !password.isEmpty else {
            throw AuthError.invalidInput("请输入密码。")
        }
        guard password.count <= maxFieldLength else {
            throw AuthError.invalidInput("密码不能超过 \(maxFieldLength) 个字符。")
        }
        if kind == .register, let confirmation, confirmation != password {
            throw AuthError.invalidInput("两次输入的密码不一样。")
        }
        return (normalized, password)
    }

    public static func shouldInvalidateSession(status: Int, errorCode: String?) -> Bool {
        status == 401 && errorCode == "expired"
    }
}
