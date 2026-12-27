import Foundation
import SwiftUI
import GameCore

@MainActor
final class AuthViewModel: ObservableObject {
    enum Phase: Equatable {
        case loading
        case guest
        case gate
        case account
        case signedIn
    }

    @Published private(set) var phase: Phase = .loading
    @Published private(set) var session: AuthSession?
    @Published private(set) var gateCookie: String?
    @Published private(set) var expiredUsername: String?
    @Published private(set) var isBusy = false
    @Published var errorMessage: String?

    private let service: AuthService

    init() {
        let store = KeychainCredentialStore()
        let http = URLSessionHTTPClient(timeout: 15)
        let baseURL = AppConfiguration.baseURL
        let gateService = GateService(baseURL: baseURL, http: http)
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        let device = DeviceIdentity(id: AppConfiguration.deviceID(),
                                    name: AppConfiguration.deviceName)
        service = AuthService(gateService: gateService, api: api,
                              store: store, device: device)
        service.load()
        syncFromService()
        phase = session == nil ? .guest : .signedIn
    }

    func continueOffline() {
        errorMessage = nil
        if session == nil {
            phase = .guest
        }
    }

    func requestLogin() {
        errorMessage = nil
        if gateCookie == nil {
            phase = .gate
        } else {
            phase = .account
        }
    }

    func cancelGate() {
        errorMessage = nil
        phase = .guest
    }

    func unlockGate(_ code: String) async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.unlockGate(accessCode: code)
            syncFromService()
            phase = .account
        } catch {
            errorMessage = message(for: error)
            syncFromService()
        }
    }

    func unlockGateOnly(_ code: String) async -> Bool {
        guard begin() else { return false }
        defer { isBusy = false }
        do {
            try await service.unlockGate(accessCode: code)
            syncFromService()
            if session == nil {
                phase = .guest
            }
            return true
        } catch {
            errorMessage = message(for: error)
            syncFromService()
            return false
        }
    }

    func login(username: String, password: String) async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.login(username: username, password: password)
            syncFromService()
            phase = session == nil ? .guest : .signedIn
        } catch {
            errorMessage = message(for: error)
            syncFromService()
        }
    }

    func register(username: String, password: String, confirmation: String) async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            let values = try AuthValidation.validateRegistration(
                username: username, password: password, confirmation: confirmation
            )
            try await service.register(username: values.0, password: values.1)
            syncFromService()
            phase = session == nil ? .guest : .signedIn
        } catch {
            errorMessage = message(for: error)
            syncFromService()
        }
    }

    func refreshAccount() async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.refreshAccount()
        } catch {
            errorMessage = message(for: error)
        }
        syncFromService()
        phase = session == nil ? .guest : .signedIn
    }

    func logout() async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.logout()
            syncFromService()
            phase = .guest
        } catch {
            errorMessage = message(for: error)
            syncFromService()
        }
    }

    func clearError() {
        errorMessage = nil
    }

    private func begin() -> Bool {
        guard !isBusy else { return false }
        isBusy = true
        errorMessage = nil
        return true
    }

    private func syncFromService() {
        session = service.session
        gateCookie = service.gateCookie
        if case .expired(let username) = service.status {
            expiredUsername = username
        } else {
            expiredUsername = nil
        }
    }

    private func message(for error: Error) -> String {
        if let authError = error as? AuthError, let description = authError.errorDescription {
            return description
        }
        return error.localizedDescription
    }
}
