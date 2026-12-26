import SwiftUI

struct RootView: View {
    @StateObject private var model = AuthViewModel()

    var body: some View {
        ZStack {
            Color(red: 0.055, green: 0.063, blue: 0.07)
                .ignoresSafeArea()
            switch model.phase {
            case .loading:
                ProgressView()
                    .tint(.white)
            case .gate:
                GateView(model: model)
            case .account:
                AccountView(model: model, expiredUsername: nil)
            case .expired:
                AccountView(model: model, expiredUsername: model.expiredUsername)
            case .signedIn:
                HomeView(model: model)
            }
        }
        .preferredColorScheme(.dark)
    }
}
