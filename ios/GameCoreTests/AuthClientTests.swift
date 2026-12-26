import XCTest
import GameCore

private actor MockTransport: AuthTransport {
    private(set) var requests: [APIRequest] = []
    private let handler: @Sendable (APIRequest) throws -> HTTPResponse

    init(handler: @escaping @Sendable (APIRequest) throws -> HTTPResponse) {
        self.handler = handler
    }

    func send(_ request: APIRequest, baseURL: URL) async throws -> HTTPResponse {
        requests.append(request)
        return try handler(request)
    }

    func recordedRequests() -> [APIRequest] {
        requests
    }
}

private final class MemorySessionStorage: AuthSessionStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var value: AuthSession?
    private var failed = false

    init(initial: AuthSession? = nil) {
        self.value = initial
    }

    func load() throws -> AuthSession? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

    func save(_ session: AuthSession) throws {
        lock.lock()
        defer { lock.unlock() }
        if failed {
            throw AuthError.storage("保存登录状态失败。")
        }
        value = session
    }

    func delete() throws {
        lock.lock()
        defer { lock.unlock() }
        value = nil
    }

    func setFailed(_ flag: Bool) {
        lock.lock()
        defer { lock.unlock() }
        failed = flag
    }

    func current() -> AuthSession? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}

final class AuthClientTests: XCTestCase {
    private let baseURL = URL(string: "https://game.example/__api/")!
    private let device = DeviceIdentity(id: "device-1", name: "iPhone")
    private let subject = "0123456789abcdef0123456789abcdef"

    private func successBody() -> Data {
        Data("""
        {"subject":"\(subject)","token":"token-1","name":"survivor","nickname":"独行者"}
        """.utf8)
    }

    func testLoginPersistsSessionAndRestores() async throws {
        let body = successBody()
        let transport = MockTransport { _ in
            HTTPResponse(statusCode: 200, body: body)
        }
        let storage = MemorySessionStorage()
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)

        let session = try await client.authenticate(
            kind: .login,
            name: "survivor",
            password: "secret",
            confirmation: nil
        )
        XCTAssertEqual(session.subject, subject)
        XCTAssertEqual(session.token, "token-1")
        XCTAssertEqual(session.nickname, "独行者")
        XCTAssertEqual(storage.current(), session)
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests[0].path, "login")

        let restoredClient = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)
        let restored = try await restoredClient.restore()
        XCTAssertEqual(restored, session)
    }

    func testLoginServerErrorDoesNotPersist() async {
        let transport = MockTransport { _ in
            HTTPResponse(
                statusCode: 401,
                body: Data("""
                {"error":"bad_credentials","message":"账号或密码不正确"}
                """.utf8)
            )
        }
        let storage = MemorySessionStorage()
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)

        do {
            _ = try await client.authenticate(kind: .login, name: "survivor", password: "wrong", confirmation: nil)
            XCTFail("Expected authentication failure")
        } catch let error as AuthError {
            XCTAssertEqual(error, .server(status: 401, code: "bad_credentials", message: "账号或密码不正确"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertNil(storage.current())
        let session = await client.currentSession()
        XCTAssertNil(session)
    }

    func testLoginRejectsInvalidResponse() async {
        let transport = MockTransport { _ in
            HTTPResponse(
                statusCode: 200,
                body: Data("""
                {"subject":"invalid","token":"token-1","name":"survivor","nickname":"n"}
                """.utf8)
            )
        }
        let storage = MemorySessionStorage()
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)

        do {
            _ = try await client.authenticate(kind: .login, name: "survivor", password: "secret", confirmation: nil)
            XCTFail("Expected invalid response")
        } catch let error as AuthError {
            XCTAssertEqual(error, .invalidResponse)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertNil(storage.current())
    }

    func testLoginStorageFailureDoesNotActivateSession() async {
        let body = successBody()
        let transport = MockTransport { _ in
            HTTPResponse(statusCode: 200, body: body)
        }
        let storage = MemorySessionStorage()
        storage.setFailed(true)
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)

        do {
            _ = try await client.authenticate(kind: .login, name: "survivor", password: "secret", confirmation: nil)
            XCTFail("Expected storage failure")
        } catch let error as AuthError {
            XCTAssertEqual(error, .storage("保存登录状态失败。"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        let session = await client.currentSession()
        XCTAssertNil(session)
    }

    func testTransportFailureMapsToOffline() async {
        let transport = MockTransport { _ in
            throw URLError(.notConnectedToInternet)
        }
        let storage = MemorySessionStorage()
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)

        do {
            _ = try await client.authenticate(kind: .login, name: "survivor", password: "secret", confirmation: nil)
            XCTFail("Expected offline error")
        } catch let error as AuthError {
            XCTAssertEqual(error, .offline)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testAlreadyAuthenticatedRejectsSecondLogin() async throws {
        let body = successBody()
        let transport = MockTransport { _ in
            HTTPResponse(statusCode: 200, body: body)
        }
        let storage = MemorySessionStorage()
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)

        _ = try await client.authenticate(kind: .login, name: "survivor", password: "secret", confirmation: nil)
        do {
            _ = try await client.authenticate(kind: .login, name: "survivor", password: "secret", confirmation: nil)
            XCTFail("Expected already authenticated")
        } catch let error as AuthError {
            XCTAssertEqual(error, .alreadyAuthenticated)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        let count = await transport.recordedRequests().count
        XCTAssertEqual(count, 1)
    }

    func testLogoutClearsSessionAndSendsBearer() async throws {
        let transport = MockTransport { _ in
            HTTPResponse(statusCode: 200, body: Data("{}".utf8))
        }
        let storage = MemorySessionStorage(
            initial: AuthSession(subject: subject, token: "token-1", name: "survivor", nickname: "n")
        )
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)
        _ = try await client.restore()

        try await client.logout()

        let session = await client.currentSession()
        XCTAssertNil(session)
        XCTAssertNil(storage.current())
        let requests = await transport.recordedRequests()
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests[0].path, "logout")
        XCTAssertEqual(requests[0].headers["Authorization"], "Bearer token-1")
    }

    func testLogoutExpiredClearsLocalSession() async throws {
        let transport = MockTransport { _ in
            HTTPResponse(statusCode: 401, body: Data("""
            {"error":"expired","message":"登录失效了"}
            """.utf8))
        }
        let storage = MemorySessionStorage(
            initial: AuthSession(subject: subject, token: "token-1", name: "survivor", nickname: "n")
        )
        let client = AuthClient(baseURL: baseURL, device: device, transport: transport, storage: storage)
        _ = try await client.restore()

        do {
            try await client.logout()
            XCTFail("Expected expired error")
        } catch let error as AuthError {
            XCTAssertEqual(error, .unauthorizedExpired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        let session = await client.currentSession()
        XCTAssertNil(session)
        XCTAssertNil(storage.current())
    }
}
