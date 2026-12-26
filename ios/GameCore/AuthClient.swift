import Foundation

public struct HTTPResponse: Sendable, Equatable {
    public let statusCode: Int
    public let body: Data
    public let headers: [String: String]
    public let finalURL: URL?

    public init(statusCode: Int, body: Data, headers: [String: String] = [:], finalURL: URL? = nil) {
        self.statusCode = statusCode
        self.body = body
        self.headers = headers
        self.finalURL = finalURL
    }
}

public protocol AuthTransport: Sendable {
    func send(_ request: APIRequest, baseURL: URL) async throws -> HTTPResponse
}

public actor AuthClient {
    private let baseURL: URL
    private let device: DeviceIdentity
    private let transport: any AuthTransport
    private let storage: any AuthSessionStorage
    private var session: AuthSession?

    public init(
        baseURL: URL,
        device: DeviceIdentity,
        transport: any AuthTransport,
        storage: any AuthSessionStorage
    ) {
        let baseString = baseURL.absoluteString
        self.baseURL = baseString.hasSuffix("/")
            ? baseURL
            : (URL(string: baseString + "/") ?? baseURL)
        self.device = device
        self.transport = transport
        self.storage = storage
    }

    public func currentSession() -> AuthSession? {
        session
    }

    @discardableResult
    public func restore() throws -> AuthSession? {
        if let session {
            return session
        }
        let saved = try storage.load()
        session = saved
        return saved
    }

    @discardableResult
    public func authenticate(
        kind: AccountKind,
        name: String,
        password: String,
        confirmation: String? = nil
    ) async throws -> AuthSession {
        if session != nil {
            throw AuthError.alreadyAuthenticated
        }
        let input = try AuthPolicy.validateInput(
            kind: kind,
            name: name,
            password: password,
            confirmation: confirmation
        )
        let request = try AuthRequestBuilder.authenticate(
            kind: kind,
            name: input.name,
            password: input.password,
            device: device
        )
        let response = try await send(request)
        try ensureSuccess(response, authenticated: false)
        let parsed = try AuthResponseParser.parseSession(from: response.body)
        do {
            try storage.save(parsed)
        } catch let error as AuthError {
            throw error
        } catch {
            throw AuthError.storage("保存登录状态失败。")
        }
        session = parsed
        return parsed
    }

    public func logout() async throws {
        guard let active = session else {
            throw AuthError.notAuthenticated
        }
        let request = try AuthRequestBuilder.logout(device: device, token: active.token)
        let response = try await send(request)
        let errorInfo = AuthResponseParser.parseError(from: response.body)
        if AuthPolicy.shouldInvalidateSession(status: response.statusCode, errorCode: errorInfo.code) {
            try? storage.delete()
            session = nil
            throw AuthError.unauthorizedExpired
        }
        try ensureSuccess(response, authenticated: true)
        do {
            try storage.delete()
        } catch let error as AuthError {
            throw error
        } catch {
            throw AuthError.storage("清除登录状态失败。")
        }
        session = nil
    }

    private func send(_ request: APIRequest) async throws -> HTTPResponse {
        do {
            return try await transport.send(request, baseURL: baseURL)
        } catch let error as AuthError {
            throw error
        } catch {
            throw AuthError.offline
        }
    }

    private func ensureSuccess(_ response: HTTPResponse, authenticated: Bool) throws {
        if (200..<300).contains(response.statusCode) {
            return
        }
        let info = AuthResponseParser.parseError(from: response.body)
        if AuthPolicy.shouldInvalidateSession(status: response.statusCode, errorCode: info.code) {
            if authenticated {
                try? storage.delete()
                session = nil
            }
            throw AuthError.unauthorizedExpired
        }
        throw AuthError.server(
            status: response.statusCode,
            code: info.code,
            message: info.message ?? "服务器出错了。"
        )
    }
}
