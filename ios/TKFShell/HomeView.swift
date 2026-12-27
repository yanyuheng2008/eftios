import SwiftUI
import GameCore

struct HomeView: View {
    @ObservedObject var model: AuthViewModel
    @StateObject private var offlineModel = OfflineProfileViewModel()
    @StateObject private var homeImages = HomeAssetLoader()

    @State private var showSettings = false
    @State private var showCloudSave = false
    @State private var showOfflineProfile = false
    @State private var showLogoutConfirm = false
    @State private var noticeTitle = ""
    @State private var noticeMessage = ""
    @State private var showNotice = false

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                MainMenuBackground(
                    size: geometry.size,
                    background: homeImages.background,
                    glow: homeImages.glow,
                    logo: homeImages.logo
                )

                VStack(spacing: 0) {
                    topBar
                    Spacer()
                    menuStack
                    Spacer()
                    bottomInfo
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 8)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            LobbyTaskBar(active: .menu, onSelect: handleTaskBar)
        }
        .task(id: model.gateCookie ?? "") {
            await homeImages.load(gateCookie: model.gateCookie)
        }
        .sheet(isPresented: $showSettings) {
            MainSettingsView(model: model, offlineModel: offlineModel)
        }
        .sheet(isPresented: $showCloudSave) {
            if let session = model.session {
                CloudSaveView(session: session, gateCookie: model.gateCookie ?? "")
            } else {
                Text("请先登录")
                    .padding(24)
            }
        }
        .sheet(isPresented: $showOfflineProfile) {
            OfflineProfileView(model: offlineModel)
        }
        .alert(noticeTitle, isPresented: $showNotice) {
            Button("知道了", role: .cancel) {}
        } message: {
            Text(noticeMessage)
        }
        .confirmationDialog("退出登录？", isPresented: $showLogoutConfirm, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) {
                Task { await model.logout() }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("账号进度保留在云端，本机回到离线模式。")
        }
    }

    private var topBar: some View {
        HStack(alignment: .center, spacing: 8) {
            HStack(spacing: 7) {
                Circle()
                    .fill(model.session == nil ? Color(red: 0.56, green: 0.75, blue: 0.35) : Color(red: 0.56, green: 0.75, blue: 0.35))
                    .frame(width: 8, height: 8)
                Text(model.session == nil ? "离线模式 · 单机 PVE" : "账号：\(model.session?.nickname ?? "")")
                    .font(.system(size: 13, weight: .regular))
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
            .foregroundColor(Color(red: 0.77, green: 0.76, blue: 0.7))

            Spacer()

            HStack(spacing: 5) {
                CornerTextButton(title: "设置", icon: "gearshape") {
                    showSettings = true
                }
                CornerTextButton(title: model.session == nil ? "登录" : "账号", icon: "person.crop.circle") {
                    handleAccountButton()
                }
            }
        }
    }

    private var menuStack: some View {
        VStack(spacing: 6) {
            Text("本游戏仅供免费试玩体验，禁止倒卖")
                .font(.system(size: 14, weight: .regular))
                .tracking(1.5)
                .foregroundColor(Color(red: 0.84, green: 0.77, blue: 0.61))
                .shadow(color: .black.opacity(0.85), radius: 2, x: 0, y: 1)
                .padding(.bottom, 8)
                .lineLimit(1)
                .minimumScaleFactor(0.7)

            MainMenuButton(title: "逃离塔科夫", primary: true) {
                showUnavailable("逃离塔科夫", "战局与选图模块尚未移植到 iOS。")
            }
            MainMenuButton(title: "角色", primary: false) {
                showOfflineProfile = true
            }
            MainMenuButton(title: "交易", primary: false) {
                showUnavailable("交易", "商人 / 跳蚤市场模块尚未移植到 iOS。")
            }
            MainMenuButton(title: "藏身处", primary: false) {
                showUnavailable("藏身处", "藏身处模块尚未移植到 iOS。")
            }
            MainMenuButton(title: "退出", primary: false) {
                handleExitButton()
            }
        }
    }

    private var bottomInfo: some View {
        HStack(alignment: .bottom) {
            Text("风味搜打撤 LITE 4.1.0 | 单机 PVE | 作者：iiiii空空")
                .font(.system(size: 12, weight: .regular, design: .monospaced))
                .tracking(1)
                .foregroundColor(Color(red: 0.56, green: 0.56, blue: 0.51))
                .lineLimit(1)
                .minimumScaleFactor(0.65)
            Spacer()
            Text("PvE 区域")
                .font(.system(size: 15, weight: .semibold))
                .tracking(1)
                .foregroundColor(Color(red: 0.86, green: 0.84, blue: 0.77))
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Color(red: 0.06, green: 0.07, blue: 0.07).opacity(0.85))
                .overlay(
                    RoundedRectangle(cornerRadius: 2)
                        .stroke(Color(red: 0.78, green: 0.66, blue: 0.35).opacity(0.65), lineWidth: 1)
                )
        }
    }

    private func handleTaskBar(_ tab: LobbyTaskBar.Tab) {
        switch tab {
        case .menu:
            break
        case .character:
            showOfflineProfile = true
        case .settings:
            showSettings = true
        case .hideout:
            showUnavailable("藏身处", "藏身处模块尚未移植到 iOS。")
        case .merchants:
            showUnavailable("商人", "商人模块尚未移植到 iOS。")
        case .flea:
            showUnavailable("跳蚤市场", "跳蚤市场模块尚未移植到 iOS。")
        case .presets:
            showUnavailable("预设", "改枪预设模块尚未移植到 iOS。")
        case .handbook:
            showUnavailable("手册", "手册模块尚未移植到 iOS。")
        }
    }

    private func handleAccountButton() {
        if model.session == nil {
            model.requestLogin()
        } else {
            showCloudSave = true
        }
    }

    private func handleExitButton() {
        if model.session == nil {
            showUnavailable("离线模式", "当前没有登录账号，正在离线游玩。可在右上角登录账号。")
        } else {
            showLogoutConfirm = true
        }
    }

    private func showUnavailable(_ title: String, _ message: String) {
        noticeTitle = title
        noticeMessage = message
        showNotice = true
    }
}
