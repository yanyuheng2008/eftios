import SwiftUI
import GameCore

struct HomeView: View {
    @ObservedObject var model: AuthViewModel
    @State private var showAssets = false
    @State private var showCloudSave = false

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
            HStack(spacing: 10) {
                Button("素材下载") {
                    showAssets = true
                }
                .buttonStyle(.bordered)
                .disabled(model.session == nil)
                Button("云存档同步") {
                    showCloudSave = true
                }
                .buttonStyle(.bordered)
                .disabled(model.session == nil)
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
        .sheet(isPresented: $showAssets) {
            AssetCacheView(gateCookie: model.gateCookie)
        }
        .sheet(isPresented: $showCloudSave) {
            cloudSaveSheet
        }
    }

    @ViewBuilder
    private var cloudSaveSheet: some View {
        if let session = model.session {
            CloudSaveView(session: session, gateCookie: model.gateCookie ?? "")
        } else {
            Text("请先登录")
                .padding(24)
        }
    }
}
