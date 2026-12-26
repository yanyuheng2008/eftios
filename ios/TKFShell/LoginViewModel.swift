import Combine
import Foundation
import GameCore

@MainActor
final class LoginViewModel: ObservableObject {
    @Published var kind: AccountKind = .login
    @Published var name = ""
    @Published var password = ""
    @Published var confirmation = ""
    @Published private(set) var session: AuthSession?
    @Published private(set) var busy = false
    @Published var message: String?
    @Published private(set) var configurationProblem: String?

    private let client: AuthClient?

    private init(client: AuthClient?, configurationProblem: String?) {
        self.client = client
        self.configurationProblem = configurationProblem
    }

    static func live() -> LoginViewModel {
        guard let baseURL = AppConfiguration.apiBaseURL else {
            return LoginViewModel(
                client: nil,
                configurationProblem: "未配置服务器地址（Info.plist 的 TKFAPIBaseURL）。"
            )
        }
        let client = AuthClient(
            baseURL: baseURL,
            device: DeviceIdentityStore.load(),
            transport: URLSessionAuthTransport(),
            storage: KeychainAuthStorage()
        )
        return LoginViewModel(client: client, configurationProblem: nil)
    }

    func restore() async {
        guard let client else {
            message = configurationProblem
            return
        }
        do {
            session = try await client.restore()
        } catch {
            message = describe(error)
        }
    }

    func submit() async {
        guard !busy else { return }
        guard let client else {
            message = configurationProblem
            return
        }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let result = try await client.authenticate(
                kind: kind,
                name: name,
                password: password,
                confirmation: kind == .register ? confirmation : nil
            )
            session = result
            password = ""
            confirmation = ""
        } catch {
            message = describe(error)
        }
    }

    func logout() async {
        guard !busy, let client else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            try await client.logout()
            session = nil
        } catch {
            session = await client.currentSession()
            message = describe(error)
        }
    }

    func setKind(_ next: AccountKind) {
        guard kind != next else { return }
        kind = next
        message = nil
        confirmation = ""
    }

    private func describe(_ error: Error) -> String {
        if let authError = error as? AuthError, let text = authError.errorDescription {
            return text
        }
        return error.localizedDescription
    }
}
