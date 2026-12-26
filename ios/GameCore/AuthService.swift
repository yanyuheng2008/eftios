import Foundation

public final class AuthService {
    public enum StorageKey {
        public static let gateCookie = "sdc_gate_cookie"
        public static let session = "sdc_auth_session"
        public static let expiredUsername = "sdc_auth_expired_username"
    }

    private let gateService: GateUnlocking
    private let api: AuthAPI
    private let store: CredentialStore
    private let device: DeviceIdentity

    public private(set) var gateCookie: String?
    public private(set) var session: AuthSession?
    public private(set) var status: AuthStatus = .gateRequired
    private var expiredUsername: String?

    public init(gateService: GateUnlocking, api: AuthAPI, store: CredentialStore, device: DeviceIdentity) {
        self.gateService = gateService
        self.api = api
        self.store = store
        self.device = device
    }

    public func load() {
        gateCookie = readString(key: StorageKey.gateCookie).flatMap { value in
            GateService.isValidCookieValue(value) ? value : nil
        }
        if let sessionData = try? store.data(forKey: StorageKey.session),
           let stored = try? JSONDecoder().decode(AuthSession.self, from: sessionData),
           stored.isValid {
            session = stored
            expiredUsername = nil
        } else {
            session = nil
            expiredUsername = readString(key: StorageKey.expiredUsername)
            try? store.remove(forKey: StorageKey.session)
        }
        refreshStatusAfterLoad()
    }

    @discardableResult
    public func unlockGate(accessCode: String) async throws -> GateCredential {
        let credential = try await gateService.unlock(accessCode: accessCode)
        try writeString(credential.value, key: StorageKey.gateCookie)
        gateCookie = credential.value
        refreshStatusAfterLoad()
        return credential
    }

    @discardableResult
    public func register(username: String, password: String) async throws -> AuthSession {
        let (name, pass) = try AuthValidation.validateRegistration(
            username: username, password: password, confirmation: password
        )
        guard let gate = gateCookie else { throw AuthError.gateRequired }
        let entered = try await api.register(username: name, password: pass,
                                             device: device, gateCookie: gate)
        try accept(session: entered)
        return entered
    }

    @discardableResult
    public func login(username: String, password: String) async throws -> AuthSession {
        let name = try AuthValidation.validateUsername(username)
        let pass = try AuthValidation.validatePassword(password)
        guard let gate = gateCookie else { throw AuthError.gateRequired }
        let entered = try await api.login(username: name, password: pass,
                                          device: device, gateCookie: gate)
        try accept(session: entered)
        return entered
    }

    @discardableResult
    public func refreshAccount() async throws -> AccountProfile {
        guard let gate = gateCookie else { throw AuthError.gateRequired }
        guard let current = session else { throw AuthError.missingCredential }
        do {
            let profile = try await api.me(token: current.token, gateCookie: gate)
            guard profile.subject == current.subject else {
                throw AuthError.server(
                    code: "changed",
                    message: "账号或进度已经变化，请先刷新并同步。",
                    status: 0
                )
            }
            let updated = AuthSession(
                subject: current.subject,
                token: current.token,
                username: current.username,
                nickname: profile.nickname.flatMap { $0.isEmpty ? nil : $0 } ?? current.nickname,
                epoch: profile.epoch ?? current.epoch
            )
            if updated != current {
                try persistSession(updated)
                session = updated
                status = .signedIn(updated)
            }
            return profile
        } catch AuthError.sessionExpired {
            markExpired(from: current)
            throw AuthError.sessionExpired
        }
    }

    public func logout() async throws {
        guard let gate = gateCookie else { throw AuthError.gateRequired }
        guard let current = session else { throw AuthError.missingCredential }
        do {
            try await api.logout(token: current.token, device: device, gateCookie: gate)
        } catch AuthError.sessionExpired {
            // The server already revoked the session; finish local sign-out below.
        }
        try clearSessionStorage()
        session = nil
        expiredUsername = nil
        status = gateCookie == nil ? .gateRequired : .signedOut
    }

    private func accept(session entered: AuthSession) throws {
        try persistSession(entered)
        try? store.remove(forKey: StorageKey.expiredUsername)
        expiredUsername = nil
        session = entered
        status = .signedIn(entered)
    }

    private func markExpired(from current: AuthSession) {
        try? store.remove(forKey: StorageKey.session)
        try? writeString(current.username, key: StorageKey.expiredUsername)
        session = nil
        expiredUsername = current.username
        status = .expired(username: current.username)
    }

    private func persistSession(_ value: AuthSession) throws {
        do {
            let data = try JSONEncoder().encode(value)
            try store.set(data, forKey: StorageKey.session)
        } catch let error as AuthError {
            throw error
        } catch {
            throw AuthError.storage(error.localizedDescription)
        }
    }

    private func clearSessionStorage() throws {
        do {
            try store.remove(forKey: StorageKey.session)
            try store.remove(forKey: StorageKey.expiredUsername)
        } catch let error as AuthError {
            throw error
        } catch {
            throw AuthError.storage(error.localizedDescription)
        }
    }

    private func refreshStatusAfterLoad() {
        if gateCookie == nil {
            status = .gateRequired
        } else if let session = session, session.isValid {
            status = .signedIn(session)
        } else if let expiredUsername = expiredUsername {
            status = .expired(username: expiredUsername)
        } else {
            status = .signedOut
        }
    }

    private func readString(key: String) -> String? {
        guard let data = try? store.data(forKey: key),
              let text = String(data: data, encoding: .utf8),
              !text.isEmpty else {
            return nil
        }
        return text
    }

    private func writeString(_ value: String, key: String) throws {
        do {
            try store.set(Data(value.utf8), forKey: key)
        } catch let error as AuthError {
            throw error
        } catch {
            throw AuthError.storage(error.localizedDescription)
        }
    }
}
