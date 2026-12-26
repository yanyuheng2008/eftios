import Foundation
import SwiftUI
import GameCore

@MainActor
struct RootView: View {
    @StateObject private var gateModel = GateViewModel.live()
    @StateObject private var loginModel = LoginViewModel.live()
    @State private var gatePassed = RootView.initialGatePassed()

    var body: some View {
        if gatePassed {
            LoginView(model: loginModel, onRequestGate: {
                gatePassed = false
            })
        } else {
            GateView(model: gateModel, onPassed: {
                gatePassed = true
            })
        }
    }

    private static func initialGatePassed() -> Bool {
        guard let baseURL = AppConfiguration.apiBaseURL else {
            return false
        }
        let cookies = HTTPCookieStorage.shared.cookies(for: baseURL) ?? []
        return GateCookiePolicy.hasValidGateCookie(in: cookies, for: baseURL)
    }
}
