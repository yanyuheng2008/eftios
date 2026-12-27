import SwiftUI
import GameCore

struct MainSettingsView: View {
    @ObservedObject var model: AuthViewModel
    @ObservedObject var offlineModel: OfflineProfileViewModel
    @Environment(\.dismiss) private var dismiss

    @State private var showAssets = false
    @State private var showCloud = false
    @State private var showOffline = false
    @State private var showGate = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("设置")
                    .font(.title2.bold())
                Spacer()
                Button("完成") { dismiss() }
            }
            .padding()

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    sectionTitle("离线档案")
                    VStack(alignment: .leading, spacing: 8) {
                        Text("昵称：\(offlineModel.profile.nickname) · 阵营：\(offlineModel.profile.side)")
                            .font(.body)
                        Button("编辑离线档案") {
                            showOffline = true
                        }
                        .buttonStyle(.bordered)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.gray.opacity(0.2))
                    .clipShape(RoundedRectangle(cornerRadius: 10))

                    sectionTitle("在线功能")
                    VStack(alignment: .leading, spacing: 10) {
                        Text(model.gateCookie == nil ? "访问码：未输入" : "访问码：已输入")
                            .font(.footnote)
                            .foregroundColor(.secondary)
                        HStack(spacing: 10) {
                            Button("输入访问码") {
                                showGate = true
                            }
                            .buttonStyle(.bordered)
                            Button("素材下载") {
                                showAssets = true
                            }
                            .buttonStyle(.bordered)
                        }
                        if let session = model.session {
                            Text("账号：\(session.username)（\(session.nickname)）")
                                .font(.footnote)
                                .foregroundColor(.secondary)
                            HStack(spacing: 10) {
                                Button("云存档同步") {
                                    showCloud = true
                                }
                                .buttonStyle(.bordered)
                                Button("退出登录", role: .destructive) {
                                    dismiss()
                                    Task { await model.logout() }
                                }
                                .buttonStyle(.bordered)
                            }
                        } else {
                            Text("当前为离线模式（未登录）")
                                .font(.footnote)
                                .foregroundColor(.secondary)
                            Button("登录 / 注册") {
                                dismiss()
                                model.requestLogin()
                            }
                            .buttonStyle(.borderedProminent)
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.gray.opacity(0.2))
                    .clipShape(RoundedRectangle(cornerRadius: 10))

                    sectionTitle("关于")
                    Text("风味搜打撤 LITE 4.1.0 | 单机 PVE | 作者：iiiii空空")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                }
                .padding(16)
            }
        }
        .sheet(isPresented: $showAssets) {
            AssetCacheView(gateCookie: model.gateCookie)
        }
        .sheet(isPresented: $showCloud) {
            if let session = model.session {
                CloudSaveView(session: session, gateCookie: model.gateCookie ?? "")
            } else {
                Text("请先登录")
                    .padding(24)
            }
        }
        .sheet(isPresented: $showOffline) {
            OfflineProfileView(model: offlineModel)
        }
        .sheet(isPresented: $showGate) {
            GatePromptView(model: model)
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.headline)
            .foregroundColor(Color(red: 0.78, green: 0.66, blue: 0.35))
    }
}
