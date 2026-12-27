import Foundation
import SwiftUI
import GameCore

struct CharacterView: View {
    enum Tab: String, CaseIterable, Identifiable {
        case overall = "总览"
        case gear = "装备"
        case health = "健康"
        case skills = "技能"
        case map = "地图"
        case tasks = "任务"
        case achievements = "成就"
        case prestige = "转生"

        var id: String { rawValue }

        var icon: String {
            switch self {
            case .overall: return "person.crop.circle"
            case .gear: return "shield.lefthalf.filled"
            case .health: return "heart"
            case .skills: return "chart.bar"
            case .map: return "map"
            case .tasks: return "list.bullet"
            case .achievements: return "trophy"
            case .prestige: return "arrow.triangle.2.circlepath"
            }
        }
    }

    @ObservedObject var auth: AuthViewModel
    @ObservedObject var offline: OfflineProfileViewModel
    @StateObject private var stats = CharacterViewModel()
    @Environment(\.dismiss) private var dismiss
    @State private var tab: Tab = .overall
    @State private var showEditProfile = false

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.08, green: 0.09, blue: 0.08),
                    Color(red: 0.03, green: 0.035, blue: 0.03)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()

            VStack(spacing: 0) {
                topBar
                tabBar
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if tab == .overall {
                            overallPanel
                        } else {
                            placeholderPanel(tab)
                        }
                    }
                    .padding(16)
                }
            }
        }
        .preferredColorScheme(.dark)
        .task {
            stats.refresh(auth: auth)
        }
        .sheet(isPresented: $showEditProfile) {
            OfflineProfileView(model: offline)
        }
    }

    private var topBar: some View {
        HStack {
            Button {
                dismiss()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.left")
                    Text("返回大厅")
                }
                .font(.system(size: 15, weight: .medium))
                .foregroundColor(Color(red: 0.85, green: 0.83, blue: 0.74))
                .padding(.horizontal, 12)
                .frame(height: 36)
                .background(Color(red: 0.16, green: 0.17, blue: 0.17))
                .overlay(Rectangle().stroke(Color.white.opacity(0.18), lineWidth: 1))
            }
            .buttonStyle(.plain)
            Spacer()
            Text("角色")
                .font(.system(size: 24, weight: .semibold))
                .tracking(4)
                .foregroundColor(Color(red: 0.88, green: 0.86, blue: 0.78))
            Spacer()
            Color.clear.frame(width: 100, height: 1)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Color.black.opacity(0.45))
    }

    private var tabBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(Tab.allCases) { item in
                    Button {
                        tab = item
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: item.icon)
                                .font(.system(size: 13, weight: .semibold))
                            Text(item.rawValue)
                                .font(.system(size: 14, weight: .medium))
                        }
                        .foregroundColor(tab == item ? Color.black : Color(red: 0.77, green: 0.76, blue: 0.7))
                        .padding(.horizontal, 13)
                        .frame(height: 36)
                        .background(
                            Group {
                                if tab == item {
                                    Color(red: 0.68, green: 0.65, blue: 0.55)
                                } else {
                                    Color(red: 0.18, green: 0.19, blue: 0.19)
                                }
                            }
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
        }
        .background(Color.black.opacity(0.32))
        .overlay(
            Rectangle()
                .frame(height: 1)
                .foregroundColor(Color.white.opacity(0.12)),
            alignment: .bottom
        )
    }

    private var overallPanel: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 16) {
                ZStack {
                    RoundedRectangle(cornerRadius: 4)
                        .fill(Color(red: 0.1, green: 0.11, blue: 0.1))
                    Image(systemName: "person.fill")
                        .font(.system(size: 56))
                        .foregroundColor(Color(red: 0.68, green: 0.66, blue: 0.58))
                }
                .frame(width: 120, height: 140)
                .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.white.opacity(0.18), lineWidth: 1))

                VStack(alignment: .leading, spacing: 8) {
                    Text(offline.profile.nickname)
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundColor(Color(red: 0.9, green: 0.88, blue: 0.8))
                    Text("阵营：\(offline.profile.side)")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundColor(Color(red: 0.75, green: 0.68, blue: 0.5))
                    Text(accountLine)
                        .font(.footnote)
                        .foregroundColor(.secondary)
                    Text("建档时间：\(formatDate(offline.profile.created))")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                    Button("编辑离线档案") {
                        showEditProfile = true
                    }
                    .buttonStyle(.bordered)
                }
                Spacer()
            }

            infoRow(title: "本机素材缓存",
                    value: "\(stats.cacheStats.fileCount) 个文件 · \(formatBytes(stats.cacheStats.totalBytes))")
            infoRow(title: "本机存档",
                    value: stats.localSaveFiles == 0 ? "暂无存档数据" : "\(stats.localSaveFiles) 个文件 · \(formatBytes(stats.localSaveBytes))")
            infoRow(title: "版本",
                    value: "风味搜打撤 LITE 4.1.0 | 单机 PVE")
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(red: 0.09, green: 0.1, blue: 0.09).opacity(0.9))
        .overlay(Rectangle().stroke(Color(red: 0.5, green: 0.47, blue: 0.38).opacity(0.5), lineWidth: 1))
    }

    private var accountLine: String {
        if let session = auth.session {
            return "账号：\(session.username)（已登录）"
        }
        return "离线模式（未登录）"
    }

    private func placeholderPanel(_ item: Tab) -> some View {
        VStack(spacing: 14) {
            Image(systemName: item.icon)
                .font(.system(size: 42))
                .foregroundColor(Color(red: 0.72, green: 0.68, blue: 0.55))
            Text(item.rawValue)
                .font(.system(size: 22, weight: .semibold))
                .foregroundColor(Color(red: 0.88, green: 0.86, blue: 0.78))
            Text("该模块尚未移植到 iOS。当前已完成角色页框架与离线档案，后续里程碑将接入对应玩法数据。")
                .font(.footnote)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 420)
        }
        .padding(30)
        .frame(maxWidth: .infinity)
        .background(Color(red: 0.09, green: 0.1, blue: 0.09).opacity(0.9))
        .overlay(Rectangle().stroke(Color(red: 0.5, green: 0.47, blue: 0.38).opacity(0.5), lineWidth: 1))
    }

    private func infoRow(title: String, value: String) -> some View {
        HStack {
            Text(title)
                .font(.footnote)
                .foregroundColor(.secondary)
            Spacer()
            Text(value)
                .font(.footnote)
                .foregroundColor(Color(red: 0.84, green: 0.82, blue: 0.75))
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 10)
        .background(Color.black.opacity(0.25))
    }

    private func formatBytes(_ value: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        return formatter.string(fromByteCount: value)
    }

    private func formatDate(_ millis: Int64) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(millis) / 1000.0)
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }
}
