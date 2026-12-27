import SwiftUI
import GameCore

struct HomeView: View {
    @ObservedObject var model: AuthViewModel
    @StateObject private var offlineModel = OfflineProfileViewModel()
    @State private var showAssets = false
    @State private var showCloudSave = false
    @State private var showOfflineProfile = false
    @State private var showGatePrompt = false

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Text("风味搜打撤")
                    .font(.system(size: 30, weight: .bold))
                    .foregroundColor(Color(red: 0.78, green: 0.66, blue: 0.35))
                profileSection
                if let expired = model.expiredUsername, model.session == nil {
                    Text("「\(expired)」的登录已失效，可重新登录，或继续离线游玩。")
                        .font(.footnote)
                        .foregroundColor(.orange)
                        .multilineTextAlignment(.center)
                }
                if let error = model.errorMessage {
                    Text(error)
                        .font(.footnote)
                        .foregroundColor(.red)
                        .multilineTextAlignment(.center)
                }
                actionsSection
                if model.isBusy {
                    ProgressView()
                }
            }
            .padding(24)
            .frame(maxWidth: 420)
        }
        .sheet(isPresented: $showAssets) {
            AssetCacheView(gateCookie: model.gateCookie)
        }
        .sheet(isPresented: $showCloudSave) {
            cloudSaveSheet
        }
        .sheet(isPresented: $showOfflineProfile) {
            OfflineProfileView(model: offlineModel)
        }
        .sheet(isPresented: $showGatePrompt) {
            GatePromptView(model: model)
        }
    }

    @ViewBuilder
    private var profileSection: some View {
        if let session = model.session {
            VStack(spacing: 6) {
                Text("昵称：\(session.nickname)")
                    .font(.headline)
                Text("账号：\(session.username)")
                Text("会话纪元：\(session.epoch)")
                    .font(.footnote)
                    .foregroundColor(.secondary)
            }
        } else {
            VStack(spacing: 6) {
                Text("离线模式（未登录）")
                    .font(.headline)
                Text("离线档案：\(offlineModel.profile.nickname) · \(offlineModel.profile.side)")
                    .font(.footnote)
                    .foregroundColor(.secondary)
            }
        }
    }

    @ViewBuilder
    private var actionsSection: some View {
        VStack(spacing: 10) {
            HStack(spacing: 10) {
                Button("素材下载") {
                    showAssets = true
                }
                .buttonStyle(.bordered)
                Button("离线档案") {
                    showOfflineProfile = true
                }
                .buttonStyle(.bordered)
            }
            Button(model.session == nil ? "登录 / 注册" : "云存档同步") {
                if model.session == nil {
                    model.requestLogin()
                } else {
                    showCloudSave = true
                }
            }
            .buttonStyle(.bordered)
            .disabled(model.isBusy)

            if model.gateCookie == nil {
                Button("输入访问码（在线功能）") {
                    showGatePrompt = true
                }
                .buttonStyle(.bordered)
                .disabled(model.isBusy)
            }

            if model.session != nil {
                HStack(spacing: 10) {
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
                }
            }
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
