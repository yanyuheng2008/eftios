import Combine
import Foundation
import GameCore

@MainActor
final class GateViewModel: ObservableObject {
    @Published var code = ""
    @Published private(set) var busy = false
    @Published var message: String?
    @Published private(set) var passed = false
    @Published private(set) var configurationProblem: String?

    private let client: GateClient?

    private init(client: GateClient?, configurationProblem: String?) {
        self.client = client
        self.configurationProblem = configurationProblem
    }

    static func live() -> GateViewModel {
        guard let baseURL = AppConfiguration.apiBaseURL else {
            return GateViewModel(
                client: nil,
                configurationProblem: "未配置服务器地址（Info.plist 的 TKFAPIBaseURL）。"
            )
        }
        let client = GateClient(baseURL: baseURL, transport: URLSessionAuthTransport())
        return GateViewModel(client: client, configurationProblem: nil)
    }

    func submit() async -> Bool {
        guard !busy, let client else {
            message = configurationProblem
            return false
        }
        busy = true
        message = nil
        defer { busy = false }
        do {
            try await client.submit(code: code)
            code = ""
            passed = true
            return true
        } catch {
            if let gateError = error as? GateError, let text = gateError.errorDescription {
                message = text
            } else {
                message = error.localizedDescription
            }
            return false
        }
    }
}
