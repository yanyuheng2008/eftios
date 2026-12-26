import SwiftUI
import GameCore

struct CloudSaveView: View {
    @StateObject private var model: CloudSaveViewModel
    @Environment(\.dismiss) private var dismiss

    init(session: AuthSession, gateCookie: String) {
        _model = StateObject(wrappedValue: CloudSaveViewModel(session: session,
                                                              gateCookie: gateCookie))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("账号：\(model.session.username)（\(model.session.nickname)）")
                        .font(.headline)

                    if let info = model.inspection {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(localText(info))
                            Text(localStateText(info))
                            Text(remoteText(info))
                            Text("云端会话纪元：\(info.remoteEpoch)")
                                .font(.footnote)
                                .foregroundColor(.secondary)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.secondary.opacity(0.12))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    } else if model.busy {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("正在连接云端…")
                        }
                    } else {
                        Text("点「刷新状态」读取云端和本机存档信息。")
                            .foregroundColor(.secondary)
                    }

                    if !model.message.isEmpty {
                        Text(model.message)
                            .font(.footnote)
                            .foregroundColor(.secondary)
                    }
                    if let error = model.errorMessage {
                        Text(error)
                            .font(.footnote)
                            .foregroundColor(.red)
                    }

                    if model.needsConflictChoice {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("选择保留哪一边：")
                                .font(.headline)
                            HStack(spacing: 10) {
                                Button("保留本机并上传") {
                                    Task { await model.useLocal() }
                                }
                                .buttonStyle(.borderedProminent)
                                Button("使用云端存档") {
                                    Task { await model.useServer() }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .padding(12)
                        .background(Color.orange.opacity(0.12))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }

                    HStack(spacing: 10) {
                        Button("刷新状态") {
                            Task { await model.refresh() }
                        }
                        .buttonStyle(.bordered)
                        .disabled(model.busy)
                        Button("同步") {
                            Task { await model.sync() }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.busy)
                    }

                    HStack(spacing: 10) {
                        Button("从云端拉取") {
                            Task { await model.useServer() }
                        }
                        .buttonStyle(.bordered)
                        .disabled(model.busy)
                        Button("上传本机存档") {
                            Task { await model.useLocal() }
                        }
                        .buttonStyle(.bordered)
                        .disabled(model.busy)
                    }

                    if model.busy {
                        ProgressView()
                    }
                }
                .padding(16)
            }
            .navigationTitle("云存档同步")
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button("完成") { dismiss() }
                }
            }
        }
        .task {
            await model.refresh()
        }
    }

    private func localText(_ info: CloudSaveInspection) -> String {
        guard info.hasLocalData else { return "本机：暂无存档" }
        return "本机：\(info.localFileCount) 项，约 \(info.localBytes) 字节"
    }

    private func localStateText(_ info: CloudSaveInspection) -> String {
        guard info.hasLocalData else { return "本机状态：—" }
        if let record = info.record {
            return "本机状态：\(info.localDirty ? "有未同步改动" : "已同步")（本地版本 \(record.rev)）"
        }
        return "本机状态：尚未与账号绑定"
    }

    private func remoteText(_ info: CloudSaveInspection) -> String {
        guard let save = info.remoteSave else { return "云端：暂无云存档" }
        let device = save.device.map { " · \($0)" } ?? ""
        return "云端：版本 \(save.rev)\(device)"
    }
}
