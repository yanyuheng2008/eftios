import Foundation
import SwiftUI
import GameCore

@MainActor
final class AuthViewModel: ObservableObject {
    enum Phase: Equatable {
        case loading
        case gate
        case account
        case signedIn
        case expired
    }

    @Published private(set) var phase: Phase = .loading
    @Published private(set) var session: AuthSession?
    @Published private(set) var expiredUsername: String?
    @Published private(set) var isBusy = false
    @Published var errorMessage: String?

    private let service: AuthService

    var gateCookie: String? { service.gateCookie }

    init() {
        let store = KeychainCredentialStore()
        let http = URLSessionHTTPClient(timeout: 15)
        let baseURL = AppConfiguration.baseURL
        let gateService = GateService(baseURL: baseURL, http: http)
        let api = AuthAPIClient(baseURL: baseURL, http: http)
        let device = DeviceIdentity(id: AppConfiguration.deviceID(), name: AppConfiguration.deviceName)
        service = AuthService(gateService: gateService, api: api, store: store, device: device)
        service.load()
        apply(service.status)
    }

    func unlockGate(_ code: String) async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.unlockGate(accessCode: code)
        } catch {
            errorMessage = message(for: error)
        }
        apply(service.status)
    }

    func login(username: String, password: String) async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.login(username: username, password: password)
        } catch {
            errorMessage = message(for: error)
        }
        apply(service.status)
    }

    func register(username: String, password: String, confirmation: String) async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            let values = try AuthValidation.validateRegistration(
                username: username, password: password, confirmation: confirmation
            )
            try await service.register(username: values.0, password: values.1)
        } catch {
            errorMessage = message(for: error)
        }
        apply(service.status)
    }

    func refreshAccount() async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.refreshAccount()
        } catch {
            errorMessage = message(for: error)
        }
        apply(service.status)
    }

    func logout() async {
        guard begin() else { return }
        defer { isBusy = false }
        do {
            try await service.logout()
        } catch {
            errorMessage = message(for: error)
        }
        apply(service.status)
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

    private func apply(_ status: AuthStatus) {
        session = service.session
        switch status {
        case .gateRequired:
            phase = .gate
            expiredUsername = nil
        case .signedOut:
            phase = .account
            expiredUsername = nil
        case .signedIn:
            phase = .signedIn
            expiredUsername = nil
        case .expired(let username):
            phase = .expired
            expiredUsername = username
        }
    }

    private func message(for error: Error) -> String {
        if let authError = error as? AuthError, let description = authError.errorDescription {
            return description
        }
        return error.localizedDescription
    }
}
