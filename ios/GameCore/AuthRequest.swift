import Foundation

public struct APIRequest: Sendable, Equatable {
    public let method: String
    public let path: String
    public let headers: [String: String]
    public let body: Data?
    public let followRedirects: Bool

    public init(
        method: String,
        path: String,
        headers: [String: String],
        body: Data?,
        followRedirects: Bool = true
    ) {
        self.method = method
        self.path = path
        self.headers = headers
        self.body = body
        self.followRedirects = followRedirects
    }
}

public enum AuthRequestBuilder {
    public static let protocolVersion = 2

    private struct AuthBody: Encodable {
        let name: String
        let password: String
        let device: DeviceIdentity

        enum CodingKeys: String, CodingKey {
            case name
            case password
            case device
            case protocolVersion = "protocol"
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(name, forKey: .name)
            try container.encode(password, forKey: .password)
            try container.encode(AuthRequestBuilder.protocolVersion, forKey: .protocolVersion)
            try container.encode(device, forKey: .device)
        }
    }

    private struct DeviceBody: Encodable {
        let device: DeviceIdentity
    }

    public static func authenticate(
        kind: AccountKind,
        name: String,
        password: String,
        device: DeviceIdentity
    ) throws -> APIRequest {
        guard !device.id.isEmpty else {
            throw AuthError.invalidConfiguration("设备标识为空，无法登录。")
        }
        let input = try AuthPolicy.validateInput(kind: kind, name: name, password: password)
        let payload = AuthBody(name: input.name, password: input.password, device: device)
        let body = try encode(payload)
        return APIRequest(
            method: "POST",
            path: kind.rawValue,
            headers: [
                "Accept": "application/json",
                "Content-Type": "application/json"
            ],
            body: body
        )
    }

    public static func logout(device: DeviceIdentity, token: String) throws -> APIRequest {
        guard !token.isEmpty else {
            throw AuthError.notAuthenticated
        }
        let body = try encode(DeviceBody(device: device))
        return APIRequest(
            method: "POST",
            path: "logout",
            headers: [
                "Accept": "application/json",
                "Authorization": "Bearer \(token)",
                "Content-Type": "application/json"
            ],
            body: body
        )
    }

    private static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(value)
    }
}
