import XCTest
@testable import GameCore

final class AuthServiceTests: XCTestCase {
    private let device = makeTestDevice()

    func testLoadWithoutStoredCredentialsRequiresGate() {
        let service = AuthService(
            gateService: StubGateService(result: .success(GateCredential(value: "gate"))),
            api: MockAuthAPI(),
            store: InMemoryCredentialStore(),
            device: device
        )
        service.load()
        XCTAssertEqual(service.status, .gateRequired)
        XCTAssertNil(service.gateCookie)
        XCTAssertNil(service.session)
    }

    func testUnlockGatePersistsCookie() async throws {
        let store = InMemoryCredentialStore()
        let gate = StubGateService(result: .success(GateCredential(value: "gate-abc")))
        let service = AuthService(gateService: gate, api: MockAuthAPI(), store: store, device: device)
        service.load()

        try await service.unlockGate(accessCode: " TQHGC-UCZ2T ")
        XCTAssertEqual(gate.receivedCodes, [" TQHGC-UCZ2T "])
        XCTAssertEqual(service.gateCookie, "gate-abc")
        XCTAssertEqual(service.status, .signedOut)

        let restored = AuthService(gateService: gate, api: MockAuthAPI(), store: store, device: device)
        restored.load()
        XCTAssertEqual(restored.gateCookie, "gate-abc")
        XCTAssertEqual(restored.status, .signedOut)
    }

    func testFailedGateDoesNotPersistCookie() async {
        let store = InMemoryCredentialStore()
        let gate = StubGateService(result: .failure(.invalidAccessCode))
        let service = AuthService(gateService: gate, api: MockAuthAPI(), store: store, device: device)
        service.load()
        do {
            try await service.unlockGate(accessCode: "bad")
            XCTFail("Expected invalidAccessCode")
        } catch let error as AuthError {
            XCTAssertEqual(error, .invalidAccessCode)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertNil(service.gateCookie)
        XCTAssertEqual(service.status, .gateRequired)
    }

    func testLoginRequiresGate() async {
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: MockAuthAPI(),
            store: InMemoryCredentialStore(),
            device: device
        )
        service.load()
        do {
            _ = try await service.login(username: "alice", password: "secret1")
            XCTFail("Expected gateRequired")
        } catch let error as AuthError {
            XCTAssertEqual(error, .gateRequired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testLoginPersistsSessionAndRestoresIt() async throws {
        let store = InMemoryCredentialStore()
        try store.set(Data("gate-abc".utf8), forKey: AuthService.StorageKey.gateCookie)
        let api = MockAuthAPI()
        let expected = makeTestSession()
        api.loginResult = .success(expected)
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: api, store: store, device: device
        )
        service.load()
        XCTAssertEqual(service.status, .signedOut)

        let session = try await service.login(username: "  alice  ", password: "secret1")
        XCTAssertEqual(session, expected)
        XCTAssertEqual(service.status, .signedIn(expected))
        XCTAssertEqual(api.loginCalls.count, 1)
        XCTAssertEqual(api.loginCalls.first?.0, "alice")
        XCTAssertEqual(api.loginCalls.first?.3, "gate-abc")

        let restored = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: MockAuthAPI(), store: store, device: device
        )
        restored.load()
        XCTAssertEqual(restored.status, .signedIn(expected))
        XCTAssertEqual(restored.session, expected)
    }

    func testRegisterValidatesInputsBeforeCallingAPI() async throws {
        let store = InMemoryCredentialStore()
        try store.set(Data("gate-abc".utf8), forKey: AuthService.StorageKey.gateCookie)
        let api = MockAuthAPI()
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: api, store: store, device: device
        )
        service.load()
        do {
            _ = try await service.register(username: "a", password: "secret1")
            XCTFail("Expected validation error")
        } catch let error as AuthError {
            XCTAssertEqual(error, .validation("账号需为 2–16 个字。"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertTrue(api.registerCalls.isEmpty)
    }

    func testRefreshAccountUpdatesNicknameAndEpoch() async throws {
        let store = InMemoryCredentialStore()
        try store.set(Data("gate-abc".utf8), forKey: AuthService.StorageKey.gateCookie)
        let api = MockAuthAPI()
        let initial = makeTestSession(nickname: "Old")
        api.loginResult = .success(initial)
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: api, store: store, device: device
        )
        service.load()
        _ = try await service.login(username: "alice", password: "secret1")

        api.meResult = .success(AccountProfile(
            subject: MockAuthAPI.validSubject, nickname: "New", epoch: 5, hasCloudSave: true
        ))
        let profile = try await service.refreshAccount()
        XCTAssertTrue(profile.hasCloudSave)
        XCTAssertEqual(service.session?.nickname, "New")
        XCTAssertEqual(service.session?.epoch, 5)
        XCTAssertEqual(service.status, .signedIn(service.session!))
    }

    func testExpiredSessionClearsTokenAndPreservesUsername() async throws {
        let store = InMemoryCredentialStore()
        try store.set(Data("gate-abc".utf8), forKey: AuthService.StorageKey.gateCookie)
        let api = MockAuthAPI()
        api.loginResult = .success(makeTestSession())
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: api, store: store, device: device
        )
        service.load()
        _ = try await service.login(username: "alice", password: "secret1")

        api.meResult = .failure(.sessionExpired)
        do {
            _ = try await service.refreshAccount()
            XCTFail("Expected sessionExpired")
        } catch let error as AuthError {
            XCTAssertEqual(error, .sessionExpired)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertNil(service.session)
        XCTAssertEqual(service.status, .expired(username: "alice"))
        XCTAssertNil(try store.data(forKey: AuthService.StorageKey.session))

        let restored = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: MockAuthAPI(), store: store, device: device
        )
        restored.load()
        XCTAssertEqual(restored.status, .expired(username: "alice"))
    }

    func testLogoutClearsLocalSessionAfterServerSuccess() async throws {
        let store = InMemoryCredentialStore()
        try store.set(Data("gate-abc".utf8), forKey: AuthService.StorageKey.gateCookie)
        let api = MockAuthAPI()
        api.loginResult = .success(makeTestSession())
        api.logoutResult = .success(())
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: api, store: store, device: device
        )
        service.load()
        _ = try await service.login(username: "alice", password: "secret1")

        try await service.logout()
        XCTAssertNil(service.session)
        XCTAssertEqual(service.status, .signedOut)
        XCTAssertEqual(api.logoutCalls.count, 1)
        XCTAssertEqual(api.logoutCalls.first?.0, "token-123")
        XCTAssertNil(try store.data(forKey: AuthService.StorageKey.session))
    }

    func testLogoutKeepsSessionWhenNetworkFails() async throws {
        let store = InMemoryCredentialStore()
        try store.set(Data("gate-abc".utf8), forKey: AuthService.StorageKey.gateCookie)
        let api = MockAuthAPI()
        api.loginResult = .success(makeTestSession())
        let service = AuthService(
            gateService: StubGateService(result: .failure(.invalidAccessCode)),
            api: api, store: store, device: device
        )
        service.load()
        _ = try await service.login(username: "alice", password: "secret1")

        api.logoutResult = .failure(.network("offline"))
        do {
            try await service.logout()
            XCTFail("Expected network error")
        } catch let error as AuthError {
            XCTAssertEqual(error, .network("offline"))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
        XCTAssertNotNil(service.session)
        XCTAssertEqual(service.status, .signedIn(makeTestSession()))
    }
}
