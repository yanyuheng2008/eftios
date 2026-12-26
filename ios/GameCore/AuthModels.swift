import Foundation

public struct DeviceIdentity: Codable, Equatable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct GateCredential: Codable, Equatable {
    public let value: String

    public init(value: String) {
        self.value = value
    }
}

public struct AuthSession: Codable, Equatable {
    public let subject: String
    public let token: String
    public let username: String
    public let nickname: String
    public let epoch: Int

    public init(subject: String, token: String, username: String, nickname: String, epoch: Int) {
        self.subject = subject
        self.token = token
        self.username = username
        self.nickname = nickname
        self.epoch = epoch
    }

    public var isValid: Bool {
        Self.isValidSubject(subject) && !token.isEmpty
    }

    public static func isValidSubject(_ value: String) -> Bool {
        guard value.utf8.count == 32 else { return false }
        return value.utf8.allSatisfy { byte in
            (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 102)
        }
    }
}

public struct AccountProfile: Equatable {
    public let subject: String
    public let username: String?
    public let nickname: String?
    public let epoch: Int?
    public let hasCloudSave: Bool

    public init(subject: String, username: String? = nil, nickname: String? = nil,
                epoch: Int? = nil, hasCloudSave: Bool = false) {
        self.subject = subject
        self.username = username
        self.nickname = nickname
        self.epoch = epoch
        self.hasCloudSave = hasCloudSave
    }
}

public enum AuthStatus: Equatable {
    case gateRequired
    case signedOut
    case signedIn(AuthSession)
    case expired(username: String?)
}

public enum AuthError: Error, Equatable, LocalizedError {
    case network(String)
    case server(code: String?, message: String, status: Int)
    case invalidAccessCode
    case emptyAccessCode
    case gateRequired
    case invalidResponse
    case sessionExpired
    case rateLimited
    case missingCredential
    case validation(String)
    case storage(String)

    public var errorDescription: String? {
        switch self {
        case .network(let message):
            return "网络连接失败：\(message)"
        case .server(_, let message, _):
            return message
        case .invalidAccessCode:
            return "访问码不对，请检查后重试。"
        case .emptyAccessCode:
            return "请输入访问码。"
        case .gateRequired:
            return "访问码已失效，请重新输入访问码。"
        case .invalidResponse:
            return "服务器返回的数据不完整或格式不对。"
        case .sessionExpired:
            return "登录已失效，请重新登录。"
        case .rateLimited:
            return "尝试次数过多，请稍后再试。"
        case .missingCredential:
            return "当前没有可用的登录会话。"
        case .validation(let message):
            return message
        case .storage(let message):
            return "本地凭据保存失败：\(message)"
        }
    }
}
