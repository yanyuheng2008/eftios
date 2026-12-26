import XCTest
@testable import GameCore

final class MockHTTPClient: HTTPClient {
    var requests: [HTTPRequest] = []
    var handler: (HTTPRequest) throws -> HTTPResponse

    init(handler: @escaping (HTTPRequest) throws -> HTTPResponse) {
        self.handler = handler
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return try handler(request)
    }
}

final class StubGateService: GateUnlocking {
    var result: Result<GateCredential, AuthError>
    var receivedCodes: [String] = []

    init(result: Result<GateCredential, AuthError>) {
        self.result = result
    }

    func unlock(accessCode: String) async throws -> GateCredential {
        receivedCodes.append(accessCode)
        return try result.get()
    }
}

final class MockAuthAPI: AuthAPI {
    static let validSubject = "0123456789abcdef0123456789abcdef"

    var registerResult: Result<AuthSession, AuthError> = .failure(.invalidResponse)
    var loginResult: Result<AuthSession, AuthError> = .failure(.invalidResponse)
    var meResult: Result<AccountProfile, AuthError> = .failure(.invalidResponse)
    var logoutResult: Result<Void, AuthError> = .success(())

    var registerCalls: [(String, String, DeviceIdentity, String)] = []
    var loginCalls: [(String, String, DeviceIdentity, String)] = []
    var meCalls: [(String, String)] = []
    var logoutCalls: [(String, DeviceIdentity, String)] = []

    func register(username: String, password: String, device: DeviceIdentity,
                  gateCookie: String) async throws -> AuthSession {
        registerCalls.append((username, password, device, gateCookie))
        return try registerResult.get()
    }

    func login(username: String, password: String, device: DeviceIdentity,
               gateCookie: String) async throws -> AuthSession {
        loginCalls.append((username, password, device, gateCookie))
        return try loginResult.get()
    }

    func me(token: String, gateCookie: String) async throws -> AccountProfile {
        meCalls.append((token, gateCookie))
        return try meResult.get()
    }

    func logout(token: String, device: DeviceIdentity, gateCookie: String) async throws {
        logoutCalls.append((token, device, gateCookie))
        try logoutResult.get()
    }
}

func makeTestDevice() -> DeviceIdentity {
    DeviceIdentity(id: "device-id", name: "iPhone")
}

func makeTestSession(nickname: String = "Alice") -> AuthSession {
    AuthSession(subject: MockAuthAPI.validSubject, token: "token-123", username: "alice",
                nickname: nickname, epoch: 1)
}
