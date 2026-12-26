import SwiftUI
import GameCore

struct HomeView: View {
    @ObservedObject var model: AuthViewModel

    var body: some View {
        VStack(spacing: 16) {
            Text("风味搜打撤")
                .font(.system(size: 30, weight: .bold))
                .foregroundColor(Color(red: 0.78, green: 0.66, blue: 0.35))
            if let session = model.session {
                VStack(spacing: 6) {
                    Text("昵称：\(session.nickname)")
                        .font(.headline)
                    Text("账号：\(session.username)")
                    Text("会话纪元：\(session.epoch)")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                }
            }
            if let error = model.errorMessage {
                Text(error)
                    .font(.footnote)
                    .foregroundColor(.red)
                    .multilineTextAlignment(.center)
            }
            Button("刷新账号状态") {
                Task { await model.refreshAccount() }
            }
            .buttonStyle(.bordered)
            .disabled(model.isBusy)
            Button("退出登录", role: .destructive) {
                Task { await model.logout() }
            }
            .buttonStyle(.bordered)
            .disabled(model.isBusy)
            if model.isBusy {
                ProgressView()
            }
        }
        .padding(24)
        .frame(maxWidth: 420)
    }
}
