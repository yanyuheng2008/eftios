import Foundation

public protocol AuthAPI {
    func register(username: String, password: String, device: DeviceIdentity,
                  gateCookie: String) async throws -> AuthSession
    func login(username: String, password: String, device: DeviceIdentity,
               gateCookie: String) async throws -> AuthSession
    func me(token: String, gateCookie: String) async throws -> AccountProfile
    func logout(token: String, device: DeviceIdentity, gateCookie: String) async throws
}

public final class AuthAPIClient: AuthAPI {
    private let baseURL: URL
    private let http: HTTPClient
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    public init(baseURL: URL, http: HTTPClient) {
        self.baseURL = baseURL
        self.http = http
    }

    public func register(username: String, password: String, device: DeviceIdentity,
                         gateCookie: String) async throws -> AuthSession {
        try await enter(path: "__api/register", username: username, password: password,
                        device: device, gateCookie: gateCookie)
    }

    public func login(username: String, password: String, device: DeviceIdentity,
                      gateCookie: String) async throws -> AuthSession {
        try await enter(path: "__api/login", username: username, password: password,
                        device: device, gateCookie: gateCookie)
    }

    public func me(token: String, gateCookie: String) async throws -> AccountProfile {
        let headers = baseHeaders(gateCookie: gateCookie, token: token, json: false)
        let response = try await http.send(HTTPRequest(
            method: "GET",
            url: endpoint("__api/me"),
            headers: headers
        ))
        try validate(response, treatExpiredAsSession: true)
        let dto: MeResponseDTO = try decode(response.body)
        guard AuthSession.isValidSubject(dto.subject) else {
            throw AuthError.invalidResponse
        }
        return AccountProfile(subject: dto.subject, nickname: dto.nickname,
                              epoch: dto.epoch, hasCloudSave: dto.hasSave)
    }

    public func logout(token: String, device: DeviceIdentity, gateCookie: String) async throws {
        let payload = try encoder.encode(LogoutRequest(device: device))
        let headers = baseHeaders(gateCookie: gateCookie, token: token, json: true)
        let response = try await http.send(HTTPRequest(
            method: "POST",
            url: endpoint("__api/logout"),
            headers: headers,
            body: payload
        ))
        try validate(response, treatExpiredAsSession: true)
    }

    private func enter(path: String, username: String, password: String,
                       device: DeviceIdentity, gateCookie: String) async throws -> AuthSession {
        let payload = try encoder.encode(CredentialsRequest(
            name: username, password: password, protocolVersion: 2, device: device
        ))
        let headers = baseHeaders(gateCookie: gateCookie, token: nil, json: true)
        let response = try await http.send(HTTPRequest(
            method: "POST",
            url: endpoint(path),
            headers: headers,
            body: payload
        ))
        try validate(response, treatExpiredAsSession: false)
        let dto: LoginResponseDTO = try decode(response.body)
        guard AuthSession.isValidSubject(dto.subject), !dto.token.isEmpty else {
            throw AuthError.invalidResponse
        }
        return AuthSession(
            subject: dto.subject,
            token: dto.token,
            username: dto.name ?? "",
            nickname: dto.nickname ?? "",
            epoch: dto.epoch ?? 0
        )
    }

    private func baseHeaders(gateCookie: String, token: String?, json: Bool) -> [String: String] {
        var headers: [String: String] = [
            "Accept": "application/json",
            "Cookie": "\(GateService.cookieName)=\(gateCookie)"
        ]
        if json {
            headers["Content-Type"] = "application/json"
        }
        if let token = token, !token.isEmpty {
            headers["Authorization"] = "Bearer \(token)"
        }
        return headers
    }

    private func endpoint(_ path: String) -> URL {
        var url = baseURL
        for part in path.split(separator: "/") {
            url.appendPathComponent(String(part))
        }
        return url
    }

    private func validate(_ response: HTTPResponse, treatExpiredAsSession: Bool) throws {
        guard (200...299).contains(response.statusCode) else {
            if response.isHTMLError && (response.statusCode == 401 || response.statusCode == 403) {
                throw AuthError.gateRequired
            }
            let body = try? decoder.decode(APIErrorBody.self, from: response.body)
            if treatExpiredAsSession, response.statusCode == 401, body?.error == "expired" {
                throw AuthError.sessionExpired
            }
            if let body = body {
                throw AuthError.server(
                    code: body.error,
                    message: body.message ?? "服务器出错了。",
                    status: response.statusCode
                )
            }
            throw AuthError.server(
                code: nil,
                message: "请求失败（HTTP \(response.statusCode)）。",
                status: response.statusCode
            )
        }
    }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        guard !data.isEmpty else { throw AuthError.invalidResponse }
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw AuthError.invalidResponse
        }
    }
}

private struct CredentialsRequest: Encodable {
    let name: String
    let password: String
    let protocolVersion: Int
    let device: DeviceIdentity

    enum CodingKeys: String, CodingKey {
        case name
        case password
        case device
        case protocolVersion = "protocol"
    }
}

private struct LogoutRequest: Encodable {
    let device: DeviceIdentity
}

private struct APIErrorBody: Decodable {
    let error: String?
    let message: String?
}

private struct LoginResponseDTO: Decodable {
    let subject: String
    let token: String
    let name: String?
    let nickname: String?
    let epoch: Int?
}

private struct MeResponseDTO: Decodable {
    let subject: String
    let nickname: String?
    let epoch: Int?
    let hasSave: Bool

    enum CodingKeys: String, CodingKey {
        case subject
        case nickname
        case epoch
        case save
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        subject = try container.decode(String.self, forKey: .subject)
        nickname = try container.decodeIfPresent(String.self, forKey: .nickname)
        epoch = try container.decodeIfPresent(Int.self, forKey: .epoch)
        if container.contains(.save) {
            let isNil = (try? container.decodeNil(forKey: .save)) ?? true
            hasSave = !isNil
        } else {
            hasSave = false
        }
    }
}
